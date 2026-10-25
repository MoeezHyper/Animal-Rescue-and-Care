import React, { useEffect, useState } from 'react';
import { View, Text, TouchableOpacity, StyleSheet, ActivityIndicator } from 'react-native';
import { useTheme } from '../context/ThemeContext';
import { petApi } from '../api/index';

// Lets the user choose one of their own pets instead of typing a pet ID.
// Pass `optional` to show a "None" choice (value becomes '').
// Pass `species` ("cat" / "dog") to only list pets of that species.
export const PetPicker = ({
  label = 'Select Pet',
  value,
  onChange,
  optional = false,
  noneLabel = 'None',
  species,
  emptyText = 'No pets yet — add a pet first',
}) => {
  const { theme } = useTheme();
  const [pets, setPets] = useState([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    petApi.getAll()
      .then(res => { if (active) setPets(res.data.pets || []); })
      .catch(() => { if (active) setPets([]); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, []);

  const wanted = species ? String(species).toLowerCase() : null;
  const visiblePets = wanted
    ? pets.filter(p => String(p.species || '').toLowerCase() === wanted)
    : pets;
  const options = optional ? [{ id: '', name: noneLabel }, ...visiblePets] : visiblePets;

  return (
    <View style={styles.wrapper}>
      <Text style={[styles.label, { color: theme.textSecondary }]}>{label}</Text>
      {loading ? (
        <ActivityIndicator color={theme.primary} style={{ alignSelf: 'flex-start' }} />
      ) : visiblePets.length === 0 && !optional ? (
        <Text style={[styles.empty, { color: theme.textSecondary }]}>{emptyText}</Text>
      ) : (
        <View style={styles.list}>
          {options.map(p => {
            const selected = (value || '') === p.id;
            return (
              <TouchableOpacity
                key={p.id || 'none'}
                onPress={() => onChange(p.id)}
                style={[styles.chip, {
                  borderColor: selected ? theme.primary : theme.border,
                  backgroundColor: selected ? theme.primaryLight : theme.surface,
                }]}
              >
                <Text style={[styles.chipText, { color: theme.text }]}>
                  {p.id ? `🐾 ${p.name}` : p.name}
                </Text>
              </TouchableOpacity>
            );
          })}
        </View>
      )}
    </View>
  );
};

const styles = StyleSheet.create({
  wrapper: { marginBottom: 14 },
  label: { fontSize: 13, fontWeight: '600', marginBottom: 8 },
  list: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: { paddingVertical: 10, paddingHorizontal: 14, borderRadius: 12, borderWidth: 1.5 },
  chipText: { fontSize: 14, fontWeight: '600' },
  empty: { fontSize: 13, fontStyle: 'italic' },
});
