// Edit a pet: a bottom sheet drawn over the current screen (Pet health and the
// pet profile). Also exports confirmRemovePet, the one way to remove a pet.
//
//   <PetEditSheet visible={!!editing} pet={editing} onClose={…} onSaved={(pet) => …} onRemoved={(pet) => …} />
//
// The host screen's root must be a flex View so the overlay can cover it.
// An in-screen overlay instead of an RN <Modal>: in dev builds, hardware
// keyboard presses inside a Modal also reach the dev-menu shortcut handler,
// so typing "rr" reloaded the app.
import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  Alert,
  BackHandler,
  KeyboardAvoidingView,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useIsFocused } from "@react-navigation/native";
import { Ionicons } from "@expo/vector-icons";
import Animated, { FadeIn, FadeOut } from "react-native-reanimated";
import { useTheme } from "../context/ThemeContext";
import { petApi } from "../api/index";
import { getErrorMessage } from "../api/axiosClient";
import { Button, IconButton, Input, SelectField, sheetIn, sheetOut, useToast } from "../ui";
import { breedBelongsToOtherSpecies, breedOptions } from "../utils/breeds";
import { invalidatePetsCache, invalidateAICache } from "../utils/petHealthCache";
import { KEYBOARD_BEHAVIOR } from "../utils/screenHelpers";
import { possessive } from "../screens/ai/checks";
import {
  INVALID_AGE_MESSAGE,
  INVALID_WEIGHT_MESSAGE,
  PhotoPickRow,
  SpeciesToggle,
  buildPetFormData,
  choosePetPhoto,
  parseAgeInput,
  parseWeightInput,
  weightInputValue,
} from "./PetFormParts";

// Cat / Dog tile for the pet's species; any other species starts with no tile
// picked and is left as it is unless the owner picks one.
const speciesTile = (species) => {
  const s = String(species || "").trim().toLowerCase();
  return s === "dog" ? "Dog" : s === "cat" ? "Cat" : null;
};

const formFrom = (pet) => ({
  name: pet?.name || "",
  breed: pet?.breed || "",
  age: pet?.age_years == null ? "" : String(pet.age_years),
  weight: weightInputValue(pet),
  species: speciesTile(pet?.species),
});

// Removals in flight, so a double tap on Remove sends one request.
const removing = new Set();

/**
 * Ask, then remove a pet and everything saved to it.
 * Options: `toast` (from useToast) for the confirmation, `onRemoved(pet)` after success.
 */
export function confirmRemovePet(pet, { toast, onRemoved } = {}) {
  if (!pet?.id) return;
  const name = pet.name || "this pet";
  const remove = async () => {
    if (removing.has(pet.id)) return;
    removing.add(pet.id);
    try {
      await petApi.delete(pet.id);
    } catch (err) {
      // Already gone (removed on another device): treat it as removed.
      // axiosClient rejects with a wrapped error that carries .status.
      const status = err?.status ?? err?.response?.status;
      if (status !== 404) {
        removing.delete(pet.id);
        Alert.alert(`Couldn't remove ${name}`, getErrorMessage(err, "Please check your connection and try again."), [
          { text: "Cancel", style: "cancel" },
          { text: "Try again", onPress: remove },
        ]);
        return;
      }
    }
    removing.delete(pet.id);
    // Removed: a failed cache wipe must not report a failed remove.
    await Promise.all([invalidatePetsCache(), invalidateAICache(pet.id)]).catch(() => {});
    toast?.success?.(`${name} removed`);
    if (onRemoved) onRemoved(pet);
  };
  Alert.alert(
    `Remove ${name}?`,
    `This also deletes ${possessive(name)} health checks, medical records, vaccinations, vet visits and meal logs. This can't be undone.`,
    [
      { text: "Cancel", style: "cancel" },
      { text: "Remove", style: "destructive", onPress: remove },
    ],
  );
}

export default function PetEditSheet({ visible, pet, onClose, onSaved, onRemoved }) {
  if (!visible || !pet) return null;
  // Keyed by pet: every opening starts from the pet's current details.
  return <SheetBody key={pet.id} pet={pet} onClose={onClose} onSaved={onSaved} onRemoved={onRemoved} />;
}

function SheetBody({ pet, onClose, onSaved, onRemoved }) {
  const { theme, type, radius, shadow } = useTheme();
  const toast = useToast();
  const [initial] = useState(() => formFrom(pet));
  const [name, setName] = useState(initial.name);
  const [breed, setBreed] = useState(initial.breed);
  const [age, setAge] = useState(initial.age);
  const [weight, setWeight] = useState(initial.weight);
  const [species, setSpecies] = useState(initial.species);
  const [photo, setPhoto] = useState(null);
  const [saving, setSaving] = useState(false);
  const mountedRef = useRef(true);
  const submittingRef = useRef(false);
  // Only the focused screen handles Android Back.
  const isFocused = useIsFocused();

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const isDirty =
    name !== initial.name ||
    breed !== initial.breed ||
    age !== initial.age ||
    weight !== initial.weight ||
    species !== initial.species ||
    !!photo;

  // Backdrop, Android Back, the close button and Cancel all ask before
  // throwing typed changes away.
  const requestClose = useCallback(() => {
    if (saving) return;
    if (!isDirty) {
      onClose?.();
      return;
    }
    Alert.alert("Discard your changes?", "What you've entered won't be saved.", [
      { text: "Keep editing", style: "cancel" },
      { text: "Discard", style: "destructive", onPress: () => onClose?.() },
    ]);
  }, [saving, isDirty, onClose]);

  useEffect(() => {
    if (!isFocused) return undefined;
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      requestClose();
      return true;
    });
    return () => sub.remove();
  }, [isFocused, requestClose]);

  const handleSave = async () => {
    const trimmed = name.trim();
    if (!trimmed) return Alert.alert("Name needed", "Type a name for your pet.");
    if (saving || submittingRef.current) return undefined;
    const ageValue = parseAgeInput(age);
    if (ageValue === null) return Alert.alert("Check the age", INVALID_AGE_MESSAGE);
    const weightValue = parseWeightInput(weight);
    if (weightValue === null) return Alert.alert("Check the weight", INVALID_WEIGHT_MESSAGE);
    submittingRef.current = true;
    setSaving(true);
    try {
      // A cleared weight sends "", which the server stores as empty.
      const fields = { name: trimmed, breed: breed.trim(), age_years: ageValue, weight_kg: weightValue };
      // A species the tiles don't cover (e.g. rabbit) stays as it is.
      if (species) fields.species = species;
      const res = await petApi.update(pet.id, buildPetFormData(fields, photo));
      // Saved: a failed cache wipe must not report a failed save.
      await invalidatePetsCache().catch(() => {});
      toast.success(`${trimmed} saved`);
      const updated = res?.data?.pet || { ...pet, ...fields, avatar_url: pet.avatar_url };
      submittingRef.current = false;
      if (mountedRef.current) setSaving(false);
      if (onSaved) onSaved(updated);
      if (onClose) onClose();
      return undefined;
    } catch (err) {
      Alert.alert(`Couldn't save ${trimmed}`, getErrorMessage(err, "Please check your connection and try again."), [
        { text: "Cancel", style: "cancel" },
        { text: "Try again", onPress: () => handleSave() },
      ]);
    }
    submittingRef.current = false;
    if (mountedRef.current) setSaving(false);
    return undefined;
  };

  const handleRemove = () =>
    confirmRemovePet(pet, {
      toast,
      onRemoved: (removed) => {
        if (onClose) onClose();
        if (onRemoved) onRemoved(removed);
      },
    });

  const shownName = name.trim() || pet.name;

  return (
    <Animated.View
      entering={FadeIn.duration(180)}
      exiting={FadeOut.duration(180)}
      style={[styles.overlayRoot, { backgroundColor: theme.overlay }]}
    >
      <Pressable
        style={StyleSheet.absoluteFill}
        onPress={requestClose}
        accessibilityRole="button"
        accessibilityLabel="Close"
      />
      {/* Android runs edge-to-edge (the window isn't resized for the keyboard),
          so pad on both platforms; the sheet scrolls when the keyboard leaves
          too little room for it. */}
      <KeyboardAvoidingView style={styles.sheetHost} behavior={KEYBOARD_BEHAVIOR} pointerEvents="box-none">
        <Animated.View
          entering={sheetIn()}
          exiting={sheetOut()}
          style={[
            styles.sheet,
            {
              backgroundColor: theme.card,
              borderTopLeftRadius: radius.xxl,
              borderTopRightRadius: radius.xxl,
              borderColor: theme.border,
            },
            shadow.lg,
          ]}
          onStartShouldSetResponder={() => true}
        >
          <View style={[styles.grabber, { backgroundColor: theme.borderStrong }]} />
          <ScrollView contentContainerStyle={styles.sheetScroll} keyboardShouldPersistTaps="handled" bounces={false}>
            <View style={styles.sheetHeader}>
              <Text
                style={[type.h2, styles.flex1, { color: theme.text }]}
                numberOfLines={1}
                accessibilityRole="header"
              >
                {`Edit ${pet.name || "pet"}`}
              </Text>
              <IconButton
                name="close"
                variant="surface"
                size="sm"
                onPress={requestClose}
                disabled={saving}
                accessibilityLabel="Close"
              />
            </View>

            <Input
              label="Name"
              value={name}
              onChangeText={setName}
              placeholder="e.g. Bella"
              leftIcon="paw-outline"
              autoCapitalize="words"
            />

            <Text style={[type.smallStrong, styles.fieldLabel, { color: theme.text }]}>Species</Text>
            <View style={styles.speciesWrap}>
              <SpeciesToggle
                value={species}
                onChange={(next) => {
                  setSpecies(next);
                  // A dog breed doesn't fit a cat (and the other way round).
                  if (breedBelongsToOtherSpecies(breed, next)) setBreed("");
                }}
                compact
              />
            </View>

            <SelectField
              label="Breed (optional)"
              value={breed}
              options={breedOptions(species)}
              onChange={setBreed}
              placeholder="Not sure"
              leftIcon="ribbon-outline"
              clearLabel="Not sure"
            />
            <Input
              label="Age in years (optional)"
              value={age}
              onChangeText={setAge}
              placeholder="e.g. 2, or 0.25 for a 3-month-old"
              leftIcon="calendar-outline"
              keyboardType="decimal-pad"
              maxLength={5}
            />
            <Input
              label="Weight in kg (optional)"
              value={weight}
              onChangeText={setWeight}
              placeholder="e.g. 4.5"
              leftIcon="scale-outline"
              keyboardType="decimal-pad"
              maxLength={7}
            />

            <PhotoPickRow
              uri={photo?.uri || pet.avatar_url}
              species={species}
              name={shownName}
              size={52}
              label={photo || pet.avatar_url ? "Change photo" : "Add a photo (optional)"}
              onPress={() => choosePetPhoto((asset) => asset && setPhoto(asset))}
            />

            <View style={styles.sheetBtnRow}>
              <Button
                title="Cancel"
                onPress={requestClose}
                variant="secondary"
                disabled={saving}
                style={styles.flex1}
              />
              <Button
                title="Save"
                icon="checkmark-circle"
                onPress={handleSave}
                disabled={!name.trim()}
                loading={saving}
                style={styles.flex1}
              />
            </View>

            <Button
              title={`Remove ${pet.name || "pet"}`}
              icon={<Ionicons name="trash-outline" size={15} color={theme.error} />}
              variant="ghost"
              size="sm"
              textStyle={{ color: theme.error }}
              onPress={handleRemove}
              disabled={saving}
              style={styles.removeBtn}
              accessibilityLabel={`Remove ${pet.name || "pet"}`}
            />
          </ScrollView>
        </Animated.View>
      </KeyboardAvoidingView>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  flex1: { flex: 1 },
  fieldLabel: { marginBottom: 8 },
  speciesWrap: { marginBottom: 14 },
  overlayRoot: {
    ...StyleSheet.absoluteFillObject,
    zIndex: 1000,
    elevation: 1000,
  },
  sheetHost: { flex: 1, justifyContent: "flex-end" },
  sheet: {
    width: "100%",
    maxHeight: "92%",
    flexShrink: 1,
    borderWidth: 1,
    borderBottomWidth: 0,
    overflow: "hidden",
  },
  grabber: { width: 44, height: 5, borderRadius: 3, alignSelf: "center", marginTop: 10 },
  sheetScroll: { padding: 20, paddingTop: 12, paddingBottom: 28 },
  sheetHeader: { flexDirection: "row", alignItems: "center", gap: 12, marginBottom: 14 },
  sheetBtnRow: { flexDirection: "row", gap: 10, marginTop: 20 },
  removeBtn: { alignSelf: "center", marginTop: 12 },
});
