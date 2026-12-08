// Shared helpers for Module 11 — Pet Adoption Platform
import React from 'react';
import { Text, TouchableOpacity, StyleSheet, Alert, Linking } from 'react-native';

export const MAX_ADOPTION_IMAGES = 5;

export const SPECIES_OPTIONS = [
  { value: 'Dog', emoji: '🐕' },
  { value: 'Cat', emoji: '🐈' },
  { value: 'Bird', emoji: '🐦' },
  { value: 'Rabbit', emoji: '🐇' },
  { value: 'Other', emoji: '🐾' },
];
export const GENDER_OPTIONS = [
  { value: 'male', label: 'Male', emoji: '♂️' },
  { value: 'female', label: 'Female', emoji: '♀️' },
  { value: 'unknown', label: 'Unknown', emoji: '❔' },
];
export const SIZE_OPTIONS = [
  { value: 'small', label: 'Small' },
  { value: 'medium', label: 'Medium' },
  { value: 'large', label: 'Large' },
];
export const HOME_TYPE_OPTIONS = [
  { value: 'house', label: 'House', emoji: '🏡' },
  { value: 'apartment', label: 'Apartment', emoji: '🏢' },
  { value: 'farm', label: 'Farm', emoji: '🌾' },
  { value: 'other', label: 'Other', emoji: '🏠' },
];

export const LISTING_STATUS_LABELS = {
  available: 'AVAILABLE',
  pending: 'MEETING ARRANGED',
  adopted: 'ADOPTED',
};
export const REQUEST_STATUS_LABELS = {
  pending: 'UNDER REVIEW',
  approved: 'APPROVED',
  rejected: 'NOT SELECTED',
  withdrawn: 'WITHDRAWN',
};

export const speciesEmoji = (species) =>
  SPECIES_OPTIONS.find((s) => s.value.toLowerCase() === String(species || '').toLowerCase())?.emoji || '🐾';

export const capitalize = (s) => (s ? String(s).charAt(0).toUpperCase() + String(s).slice(1) : '');

// 0.5 → "6 months", 1 → "1 year", 2.5 → "2.5 years"
export const formatAge = (age) => {
  if (age === null || age === undefined || age === '') return null;
  const n = Number(age);
  if (!Number.isFinite(n)) return null;
  if (n < 1) {
    const months = Math.max(1, Math.round(n * 12));
    return `${months} month${months === 1 ? '' : 's'}`;
  }
  return `${n % 1 === 0 ? n : n.toFixed(1)} year${n === 1 ? '' : 's'}`;
};

export const roleLabel = (role) =>
  ({ ngo: 'Shelter / Rescuer', admin: 'Admin', vet: 'Veterinarian', user: 'Pet owner' }[role] || 'Member');

export const formatDate = (iso) => {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
};

export const callPhone = (phone) => {
  const tel = String(phone || '').replace(/[^0-9+]/g, '');
  if (!tel) return;
  Linking.openURL(`tel:${tel}`).catch(() => Alert.alert('Phone', phone));
};

export function Chip({ label, active, onPress, theme, style }) {
  return (
    <TouchableOpacity
      onPress={onPress}
      style={[styles.chip, {
        borderColor: active ? theme.primary : theme.border,
        backgroundColor: active ? theme.primaryLight : theme.surface,
      }, style]}
    >
      <Text style={[styles.chipText, { color: active ? theme.primary : theme.text }]}>{label}</Text>
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  chip: { paddingVertical: 8, paddingHorizontal: 12, borderRadius: 20, borderWidth: 1.5 },
  chipText: { fontSize: 13, fontWeight: '600' },
});
