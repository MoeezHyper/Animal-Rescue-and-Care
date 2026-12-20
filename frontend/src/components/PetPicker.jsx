import React from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { PetFace } from '../ui/PetFace';
import { useTheme } from '../context/ThemeContext';
import { petApi } from '../api/index';
import { getErrorMessage } from '../api/axiosClient';
import { Chip } from '../ui/Chip';
import { Skeleton } from '../ui/Skeleton';
import { PawIcon } from '../ui/Paw';
import { useCachedQuery } from '../hooks/useCachedQuery';
import { qk, TTL } from '../utils/queryKeys';

// Lets the user choose one of their own pets instead of typing a pet ID.
// Pass `optional` to show a "None" choice (value becomes '').
// Pass `species` ("cat" / "dog") to only list pets of that species.
// Pass `noDefault` so a null / undefined value selects nothing (not even
// the None chip): the user has to make the choice.
export const PetPicker = ({
  label = 'Select Pet',
  value,
  onChange,
  optional = false,
  noneLabel = 'None',
  species,
  emptyText = 'No pets yet. Add a pet first',
  noDefault = false,
}) => {
  const { theme, type } = useTheme();
  // Shared, cached pet list (same entry as the Pet Health dashboard), so the
  // picker renders instantly and refetches only when stale or after a pet change.
  const { data, error: loadError, loading: firstLoad, fetching, refetch } = useCachedQuery(
    qk.pets(),
    () => petApi.getAll().then((res) => res?.data?.pets || []),
    { ttl: TTL.pets },
  );
  const pets = data || [];
  const error = loadError && !data ? getErrorMessage(loadError, "Couldn't load your pets.") : null;
  const loading = firstLoad || (fetching && !data);

  const wanted = species ? String(species).toLowerCase() : null;
  const visiblePets = wanted
    ? pets.filter(p => String(p.species || '').toLowerCase() === wanted)
    : pets;
  const options = optional ? [{ id: '', name: noneLabel }, ...visiblePets] : visiblePets;

  return (
    <View style={styles.wrapper}>
      <Text style={[type.smallStrong, styles.label, { color: theme.textSecondary }]}>{label}</Text>
      {loading ? (
        <View style={styles.list}>
          <Skeleton width={96} height={38} radius={999} />
          <Skeleton width={78} height={38} radius={999} />
          <Skeleton width={110} height={38} radius={999} />
        </View>
      ) : error ? (
        <View style={[styles.errorRow, { backgroundColor: theme.errorSoft }]}>
          <Ionicons name="cloud-offline-outline" size={16} color={theme.error} />
          <Text style={[type.small, { color: theme.error, flex: 1 }]}>{error}</Text>
          <Pressable
            onPress={refetch}
            accessibilityRole="button"
            style={({ pressed }) => [styles.retry, { borderColor: theme.primary, backgroundColor: theme.surface, opacity: pressed ? 0.7 : 1 }]}
          >
            <Text style={[type.caption, { color: theme.primary }]}>Retry{' '}</Text>
          </Pressable>
        </View>
      ) : visiblePets.length === 0 && !optional ? (
        <View style={[styles.emptyRow, { backgroundColor: theme.surfaceAlt }]}>
          <PawIcon size={16} color={theme.textMuted} />
          <Text style={[type.small, { color: theme.textSecondary, flex: 1 }]}>{emptyText}</Text>
        </View>
      ) : (
        <View style={styles.list}>
          {options.map(p => {
            const selected = noDefault && value == null ? false : (value || '') === p.id;
            return (
              <Chip
                key={p.id || 'none'}
                label={p.name}
                leading={p.id ? <PetFace species={p.species} size={18} /> : null}
                selected={selected}
                onPress={() => onChange(p.id)}
                accessibilityLabel={p.id ? `Select ${p.name}` : p.name}
              />
            );
          })}
        </View>
      )}
    </View>
  );
};

const styles = StyleSheet.create({
  wrapper: { marginBottom: 14 },
  label: { marginBottom: 8, marginLeft: 2 },
  list: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  emptyRow: { flexDirection: 'row', alignItems: 'center', gap: 8, padding: 12, borderRadius: 14 },
  errorRow: { flexDirection: 'row', alignItems: 'center', gap: 8, padding: 10, borderRadius: 14 },
  retry: { paddingVertical: 6, paddingHorizontal: 14, borderRadius: 999, borderWidth: 1.5 },
});
