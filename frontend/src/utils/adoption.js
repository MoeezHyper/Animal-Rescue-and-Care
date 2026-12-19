// Shared helpers for Module 11 - Pet Adoption Platform
import React from 'react';
import { Text, TouchableOpacity, StyleSheet, Alert, Linking } from 'react-native';
import { PetFace } from '../ui/PetFace';
import { telUri } from './phone';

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
  rejected: 'NOT ACCEPTED',
  withdrawn: 'WITHDRAWN',
};

// Caption under the "Mark meeting arranged" / "Mark available again" button
// (listing detail and applications screens say the same thing).
export const meetingCaption = (status) => (status === 'pending'
  ? 'Meeting arranged. New applications are paused until you mark it available again.'
  : 'Open to applications. Mark it once you have set up a meeting.');

// Same confirmation text wherever an application can be withdrawn.
export const withdrawMessage = (petName) =>
  `Your application for ${petName || 'this pet'} will be withdrawn. You can apply again later.`;

export const speciesEmoji = (species) =>
  SPECIES_OPTIONS.find((s) => s.value.toLowerCase() === String(species || '').toLowerCase())?.emoji || '🐾';

// Species icon for display: the drawn PetFace for Dog/Cat, the emoji otherwise.
//   <SpeciesGlyph species={listing.species} size={30} />
export const SpeciesGlyph = ({ species, size = 24, style }) => {
  const kind = String(species || '').toLowerCase();
  if (kind === 'dog' || kind === 'cat') return <PetFace species={kind} size={size * 1.15} style={style} />;
  return <Text style={[{ fontSize: size }, style]}>{speciesEmoji(species)}</Text>;
};

// Chip label for a SPECIES_OPTIONS entry: PetFace + name for Dog/Cat, plain
// "emoji name" otherwise. Pair with accessibilityLabel={speciesChipA11y(s)}
// (a Chip only reads string labels aloud).
const hasFace = (s) => ['dog', 'cat'].includes(String(s.value).toLowerCase());
export const speciesChipA11y = (s) => (hasFace(s) ? s.value : undefined);
export const speciesChipLabel = (s, size = 16) =>
  hasFace(s) ? (
    <>
      <PetFace species={s.value} size={size} />
      {` ${s.value}`}
    </>
  ) : (
    `${s.emoji} ${s.value}`
  );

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

// Listings don't store which pet they came from, so a pet's open listing is
// found from the caller's own listings (GET /adoptions/mine): one that is
// still open ('available' or 'pending') and either uses the pet's profile
// photo or has the same name and species. Returns the listing or null.
const norm = (s) => String(s || '').trim().toLowerCase();
export const findOpenListingForPet = (listings, pet) => {
  if (!pet || !Array.isArray(listings)) return null;
  const open = listings.filter((l) => l && (l.status === 'available' || l.status === 'pending'));
  const byPhoto = pet.avatar_url
    ? open.find((l) => Array.isArray(l.images) && l.images.includes(pet.avatar_url))
    : null;
  if (byPhoto) return byPhoto;
  return open.find((l) => norm(l.pet_name) === norm(pet.name) && norm(l.species) === norm(pet.species)) || null;
};

// A refused delete because applications still wait for a decision
// (DELETE /adoptions/:id → 409 { code: 'pending_applications', pending_count }).
// Returns { count, message } or null for any other error.
export const pendingApplicationsError = (err) => {
  const data = err?.data || err?.response?.data;
  if ((err?.status ?? err?.response?.status) !== 409 || data?.code !== 'pending_applications') return null;
  return { count: Number(data.pending_count) || 0, message: data.message || 'Approve or decline the open applications first.' };
};

export const roleLabel = (role) =>
  ({ ngo: 'Shelter / Rescuer', admin: 'Admin', vet: 'Veterinarian', user: 'Pet owner' }[role] || 'Member');

export const formatDate = (iso) => {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
};

export const callPhone = (phone) => {
  // telUri drops the "(0)" in '+44 (0)20 ...', which can't be dialled from abroad.
  const uri = telUri(phone);
  if (!uri) return;
  Linking.openURL(uri).catch(() => Alert.alert('Phone', phone));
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
