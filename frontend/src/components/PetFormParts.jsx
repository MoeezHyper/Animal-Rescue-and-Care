// Shared pieces of the pet add / edit forms (Add Pet page and the Pet Health
// edit sheet): species tiles, the photo row, a pet avatar with a drawn
// cat / dog face, and the form helpers.
import React, { useEffect, useState } from "react";
import { View, Text, StyleSheet, Alert } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import Animated, {
  interpolateColor,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { useTheme } from "../context/ThemeContext";
import { AnimatedPressable, Avatar, PetFace, speciesKind, usePressScale } from "../ui";
import { pickImageAsset, imageFilePart } from "../screens/ai/aiHelpers";

export const isDogSpecies = (species) => String(species || "").toLowerCase() === "dog";

// Age input → value for `age_years`: "" when blank (the backend stores NULL),
// a number 0–100, or null when the text is not a valid age.
export const parseAgeInput = (text) => {
  const trimmed = String(text || "").trim().replace(",", ".");
  if (!trimmed) return "";
  const n = Number(trimmed);
  return Number.isFinite(n) && n >= 0 && n <= 100 ? n : null;
};

export const INVALID_AGE_MESSAGE = "Enter your pet's age in years (e.g. 3, or 0.25 for a 3-month-old).";

// Weight input → value for `weight_kg`: "" when blank (the backend stores
// NULL), a number above 0 and up to 1000 rounded to 2 decimals (the column is
// DECIMAL(6,2)), or null when the text is not a valid weight.
export const parseWeightInput = (text) => {
  const trimmed = String(text || "").trim().replace(",", ".");
  if (!trimmed) return "";
  const n = Number(trimmed);
  return Number.isFinite(n) && n > 0 && n <= 1000 ? Math.round(n * 100) / 100 : null;
};

export const INVALID_WEIGHT_MESSAGE = "Enter your pet's weight in kg (e.g. 4.5), or leave it empty.";

// Text for the weight input from a pet row ("" when not set, or when the stored
// value is 0 or invalid, which the form would reject and the profile hides).
export const weightInputValue = (pet) => {
  const n = Number(pet?.weight_kg);
  if (pet?.weight_kg == null || pet.weight_kg === "" || !Number.isFinite(n) || n <= 0) return "";
  return String(n);
};

// "4.5 kg" for a pet with a weight, null without one.
export const formatWeight = (kg) => {
  const n = Number(kg);
  if (kg == null || kg === "" || !Number.isFinite(n) || n <= 0) return null;
  return `${Math.round(n * 100) / 100} kg`;
};

// Multipart body for POST/PUT /pets - the backend reads the photo from 'avatar'.
export const buildPetFormData = (fields, avatarAsset) => {
  const fd = new FormData();
  Object.entries(fields).forEach(([key, value]) => {
    fd.append(key, value == null ? "" : String(value));
  });
  if (avatarAsset) fd.append("avatar", imageFilePart(avatarAsset, "avatar"));
  return fd;
};

// Camera / gallery chooser for a square pet photo.
export const choosePetPhoto = (onPicked) => {
  Alert.alert("Pet Photo", "Choose a photo source", [
    { text: "Camera", onPress: async () => onPicked(await pickImageAsset(true, { allowsEditing: true, aspect: [1, 1], quality: 0.7 })) },
    { text: "Gallery", onPress: async () => onPicked(await pickImageAsset(false, { allowsEditing: true, aspect: [1, 1], quality: 0.7 })) },
    { text: "Cancel", style: "cancel" },
  ]);
};

// Round pet avatar: the photo when there is one, else a drawn cat / dog face
// (other species keep Avatar's usual emoji / initials fallback).
export function PetAvatar({ uri, name, species, size = 48, tone, accessibilityLabel }) {
  const { theme, pastelFor } = useTheme();
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [uri]);
  const kind = speciesKind(species);
  if ((uri && !failed) || !kind) {
    return (
      <Avatar
        uri={uri}
        name={name}
        species={String(species || "").toLowerCase()}
        tone={tone}
        size={size}
        accessibilityLabel={accessibilityLabel}
        onError={() => setFailed(true)}
      />
    );
  }
  const p = theme.pastel[tone || pastelFor(name || species)];
  return (
    <View
      accessibilityRole="image"
      accessibilityLabel={accessibilityLabel || name || (kind === "dog" ? "Dog" : "Cat")}
      style={[styles.faceCircle, { width: size, height: size, borderRadius: size / 2, backgroundColor: p.bg }]}
    >
      <PetFace species={kind} size={size * 0.72} />
    </View>
  );
}

// Big Cat / Dog selector tile with an animated fill.
function SpeciesTile({ label, species, tone, selected, onPress, compact }) {
  const { theme, type, radius, motion } = useTheme();
  const p = theme.pastel[tone];
  const { animatedStyle, handlers } = usePressScale(0.97);
  const on = useSharedValue(selected ? 1 : 0);
  useEffect(() => {
    on.value = withTiming(selected ? 1 : 0, { duration: motion.duration.base });
  }, [selected, on, motion.duration.base]);
  const offBg = theme.surface;
  const offBorder = theme.border;
  const fill = useAnimatedStyle(() => ({
    backgroundColor: interpolateColor(on.value, [0, 1], [offBg, p.bg]),
    borderColor: interpolateColor(on.value, [0, 1], [offBorder, p.fg]),
  }));
  const pop = useAnimatedStyle(() => ({ transform: [{ scale: 1 + on.value * 0.15 }] }));
  return (
    <AnimatedPressable
      onPress={onPress}
      {...handlers}
      accessibilityRole="radio"
      accessibilityLabel={label}
      accessibilityState={{ selected }}
      style={[styles.speciesTile, compact && styles.speciesTileCompact, { borderRadius: radius.md }, fill, animatedStyle]}
    >
      <Animated.View style={pop}>
        <PetFace species={species} size={compact ? 24 : 28} />
      </Animated.View>
      <Text style={[type.bodyStrong, { color: selected ? p.fg : theme.textSecondary }]}>{label}{' '}</Text>
      {selected ? <Ionicons name="checkmark-circle" size={16} color={p.fg} /> : null}
    </AnimatedPressable>
  );
}

export function SpeciesToggle({ value, onChange, compact }) {
  return (
    <View style={styles.speciesRow} accessibilityRole="radiogroup">
      <SpeciesTile label="Cat" species="cat" tone="sky" selected={value === "Cat"} onPress={() => onChange("Cat")} compact={compact} />
      <SpeciesTile label="Dog" species="dog" tone="butter" selected={value === "Dog"} onPress={() => onChange("Dog")} compact={compact} />
    </View>
  );
}

// Dashed "add a photo" row with a live avatar preview.
export function PhotoPickRow({ uri, species, name, label, onPress, size = 48 }) {
  const { theme, type, radius } = useTheme();
  const { animatedStyle, handlers } = usePressScale(0.98);
  return (
    <AnimatedPressable
      onPress={onPress}
      {...handlers}
      accessibilityRole="button"
      accessibilityLabel={label}
      style={[
        styles.photoRow,
        { borderColor: theme.primarySoft, backgroundColor: theme.primaryLight, borderRadius: radius.md },
        animatedStyle,
      ]}
    >
      <PetAvatar
        uri={uri}
        name={name}
        species={species}
        tone={species === "Dog" ? "butter" : "sky"}
        size={size}
      />
      <Text style={[type.bodyStrong, styles.flex1, { color: theme.primary }]}>{label}</Text>
      <View style={[styles.photoIcon, { backgroundColor: theme.surface }]}>
        <Ionicons name="camera-outline" size={18} color={theme.primary} />
      </View>
    </AnimatedPressable>
  );
}

const styles = StyleSheet.create({
  flex1: { flex: 1 },
  faceCircle: { alignItems: "center", justifyContent: "center", overflow: "hidden" },

  // Photo picker
  photoRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    marginTop: 4,
    padding: 10,
    borderWidth: 1.5,
    borderStyle: "dashed",
  },
  photoIcon: { width: 34, height: 34, borderRadius: 17, alignItems: "center", justifyContent: "center" },

  // Species
  speciesRow: { flexDirection: "row", gap: 10 },
  speciesTile: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingVertical: 14,
    borderWidth: 2,
  },
  speciesTileCompact: { paddingVertical: 10 },
});
