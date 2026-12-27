// Add a pet: its own page (opened from Pet health, the Home "Add pet" card and
// the "no pets yet" spots inside other flows).
//
// Params: { backAfterSave? }
//   no param           after saving, this page is replaced by the new pet's profile
//   backAfterSave true  after saving, go back to the flow that opened it
import React, { useCallback, useEffect, useRef, useState } from "react";
import { Text, StyleSheet, Alert, KeyboardAvoidingView } from "react-native";
import { CommonActions } from "@react-navigation/native";
import { useTheme } from "../context/ThemeContext";
import { petApi } from "../api/index";
import { getErrorMessage } from "../api/axiosClient";
import { Button, Card, Input, Screen, ScreenHeader, SelectField, useToast } from "../ui";
import { breedBelongsToOtherSpecies, breedOptions } from "../utils/breeds";
import { invalidatePetsCache } from "../utils/petHealthCache";
import { KEYBOARD_BEHAVIOR } from "../utils/screenHelpers";
import { PAGE_AVOIDS_KEYBOARD } from "../ui/keyboardScroll";
import {
  INVALID_AGE_MESSAGE,
  INVALID_WEIGHT_MESSAGE,
  PhotoPickRow,
  SpeciesToggle,
  buildPetFormData,
  choosePetPhoto,
  parseAgeInput,
  parseWeightInput,
} from "../components/PetFormParts";

export default function AddPetScreen({ navigation, route }) {
  const { theme, type } = useTheme();
  const toast = useToast();
  const backAfterSave = route?.params?.backAfterSave === true;
  const [name, setName] = useState("");
  // No species picked until the owner picks one.
  const [species, setSpecies] = useState(null);
  const [breed, setBreed] = useState("");
  const [age, setAge] = useState("");
  const [weight, setWeight] = useState("");
  const [photo, setPhoto] = useState(null);
  const [saving, setSaving] = useState(false);
  const mountedRef = useRef(true);
  const submittingRef = useRef(false);
  // Set right before leaving after a successful save (skips the discard check).
  const allowLeave = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const isDirty = useCallback(
    () => !!(name.trim() || species || breed.trim() || age.trim() || weight.trim() || photo),
    [name, species, breed, age, weight, photo],
  );

  // Back, swipe back and Android Back ask before throwing typed details away.
  useEffect(
    () =>
      navigation.addListener("beforeRemove", (e) => {
        if (allowLeave.current || !isDirty()) return;
        e.preventDefault();
        Alert.alert("Discard this pet?", "What you've entered won't be saved.", [
          { text: "Keep editing", style: "cancel" },
          { text: "Discard", style: "destructive", onPress: () => navigation.dispatch(e.data.action) },
        ]);
      }),
    [navigation, isDirty],
  );

  const handleSave = async () => {
    const trimmed = name.trim();
    if (!trimmed) return Alert.alert("Name needed", "Type a name for your pet.");
    if (!species) return Alert.alert("Pick cat or dog", "Tap Cat or Dog so the health checks fit your pet.");
    const ageValue = parseAgeInput(age);
    if (ageValue === null) return Alert.alert("Check the age", INVALID_AGE_MESSAGE);
    const weightValue = parseWeightInput(weight);
    if (weightValue === null) return Alert.alert("Check the weight", INVALID_WEIGHT_MESSAGE);
    // Ref guard: a fast double tap can fire before `saving` re-renders the button.
    if (submittingRef.current) return undefined;
    submittingRef.current = true;
    setSaving(true);
    let created = null;
    try {
      const res = await petApi.create(
        buildPetFormData(
          { name: trimmed, species, breed: breed.trim(), age_years: ageValue, weight_kg: weightValue },
          photo,
        ),
      );
      created = res?.data?.pet || null;
    } catch (err) {
      submittingRef.current = false;
      if (mountedRef.current) setSaving(false);
      Alert.alert(`Couldn't add ${trimmed}`, getErrorMessage(err, "Please check your connection and try again."), [
        { text: "Cancel", style: "cancel" },
        { text: "Try again", onPress: () => handleSave() },
      ]);
      return undefined;
    }

    toast.success(`${trimmed} added`);
    // Saved: a failed cache wipe must not report a failed save. The pet
    // lists reload on focus once their cache is invalidated.
    await invalidatePetsCache().catch(() => {});
    submittingRef.current = false;
    if (!mountedRef.current) return undefined;
    setSaving(false);
    allowLeave.current = true;

    // Let Pet health celebrate when the owner gets back to it.
    const routes = navigation.getState()?.routes || [];
    const prev = routes[routes.length - 2];
    if (prev?.name === "PetHealth") {
      navigation.dispatch({ ...CommonActions.setParams({ petAdded: Date.now() }), source: prev.key });
    }

    if (backAfterSave || !created?.id) {
      // Back to the flow that needed a pet (it reloads the pets list on focus).
      if (navigation.canGoBack()) navigation.goBack();
      else navigation.navigate("PetHealth");
      return undefined;
    }
    // Straight to the new pet's profile; Back from there returns to where
    // Add pet was opened.
    navigation.replace("PetDetail", {
      petId: created.id,
      petName: created.name || trimmed,
      petSpecies: created.species || species,
      petBreed: created.breed || null,
      petAvatar: created.avatar_url || null,
    });
    return undefined;
  };

  return (
    <KeyboardAvoidingView style={[styles.flex1, { backgroundColor: theme.background }]} behavior={KEYBOARD_BEHAVIOR} enabled={PAGE_AVOIDS_KEYBOARD}>
      <Screen
        keyboard={false}
        footer={(
          <Button
            title={saving ? "Adding..." : "Add pet"}
            icon="checkmark-circle"
            onPress={handleSave}
            disabled={saving || !name.trim() || !species}
            loading={saving}
            size="lg"
            fullWidth
          />
        )}
      >
        <ScreenHeader title="Add pet" subtitle="Only the name and species are needed" />

        <Card index={0}>
          <Input
            label="Pet name"
            placeholder="e.g. Buddy, Whiskers..."
            leftIcon="paw-outline"
            value={name}
            onChangeText={setName}
            autoCapitalize="words"
          />

          <Text style={[type.smallStrong, styles.fieldLabel, { color: theme.text }]}>Species</Text>
          <SpeciesToggle
            value={species}
            onChange={(next) => {
              setSpecies(next);
              // A dog breed doesn't fit a cat (and the other way round).
              if (breedBelongsToOtherSpecies(breed, next)) setBreed("");
            }}
          />
          {!species ? (
            <Text style={[type.caption, styles.hint, { color: theme.textSecondary }]}>Pick cat or dog</Text>
          ) : null}

          <SelectField
            label="Breed (optional)"
            placeholder="Not sure? Leave it empty"
            leftIcon="ribbon-outline"
            value={breed}
            options={breedOptions(species)}
            onChange={setBreed}
            clearLabel="Not sure"
            disabled={!species}
            disabledText="Pick cat or dog first"
            style={styles.afterSpecies}
          />
          <Input
            label="Age in years (optional)"
            placeholder="e.g. 2, or 0.25 for a 3-month-old"
            leftIcon="calendar-outline"
            value={age}
            onChangeText={setAge}
            keyboardType="decimal-pad"
            maxLength={5}
          />
          <Input
            label="Weight in kg (optional)"
            placeholder="e.g. 4.5"
            leftIcon="scale-outline"
            value={weight}
            onChangeText={setWeight}
            keyboardType="decimal-pad"
            maxLength={7}
          />

          <PhotoPickRow
            uri={photo?.uri}
            species={species}
            name={name}
            label={photo ? "Change photo" : "Add a photo (optional)"}
            onPress={() => choosePetPhoto((asset) => asset && setPhoto(asset))}
          />
        </Card>
      </Screen>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  flex1: { flex: 1 },
  fieldLabel: { marginBottom: 8 },
  hint: { marginTop: 6 },
  afterSpecies: { marginTop: 14 },
});
