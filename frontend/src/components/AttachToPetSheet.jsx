// "Add to a pet": link a quick check (a scan saved without a pet) to one of
// your cats or dogs. Only pets of the scan's species are listed and nothing
// is preselected. Rendered as the LAST child of a full-screen
// <View style={{ flex: 1 }}> that wraps the screen (SheetOverlay is an
// in-screen overlay, not an RN Modal).
//
//   <AttachToPetSheet
//     visible={Boolean(attachFor)}
//     prediction={attachFor}             // { id, prediction_type, result? } | null
//     onClose={() => setAttachFor(null)}
//     onAttached={(pet, prediction) => setLinkedPet(pet)}   // optional
//   />
import React, { useContext, useEffect, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { BottomTabBarHeightContext } from '@react-navigation/bottom-tabs';
import { useTheme } from '../context/ThemeContext';
import { Avatar, Button, IconButton, Skeleton, useToast } from '../ui';
import { SheetOverlay } from './ReportActionModal';
import { aiApi, petApi } from '../api/index';
import { getErrorMessage } from '../api/axiosClient';
import { useCachedQuery } from '../hooks/useCachedQuery';
import { invalidatePredictionQueries, qk, TTL } from '../utils/queryKeys';
import { invalidatePetsCache } from '../utils/petHealthCache';
import {
  CHECKS,
  aiSpecies,
  checkForPredictionType,
  isAiPet,
  possessive,
  speciesLabel,
  speciesOfType,
} from '../screens/ai/checks';

const fetchPets = () => petApi.getAll().then((r) => r?.data?.pets || []);

export default function AttachToPetSheet({ visible, prediction, onClose, onAttached }) {
  const { theme, type, radius, space } = useTheme();
  const insets = useSafeAreaInsets();
  // Inside a tab navigator the tab bar already covers the bottom inset.
  const tabBarHeight = useContext(BottomTabBarHeightContext);
  const toast = useToast();
  const [selectedId, setSelectedId] = useState(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);
  const savingRef = useRef(false);
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);

  const predictionId = prediction?.id ?? null;
  // A new scan or a fresh open never keeps an earlier choice.
  useEffect(() => {
    setSelectedId(null);
    setError(null);
  }, [visible, predictionId]);

  const { data, error: loadError, loading: firstLoad, fetching, refetch } = useCachedQuery(
    qk.pets(),
    fetchPets,
    { ttl: TTL.pets, enabled: Boolean(visible) },
  );

  const species = prediction ? speciesOfType(prediction.prediction_type, prediction.result) : null;
  const check = prediction ? checkForPredictionType(prediction.prediction_type) : null;
  const checkName = check ? CHECKS[check].name.toLowerCase() : 'check';
  const pets = (Array.isArray(data) ? data : []).filter(
    (p) => isAiPet(p) && (!species || aiSpecies(p.species) === species),
  );
  const selected = pets.find((p) => String(p.id) === String(selectedId)) || null;
  const loading = firstLoad || (fetching && !data);
  const failed = Boolean(loadError && !data);

  const close = () => {
    if (!savingRef.current) onClose?.();
  };

  const confirm = async () => {
    if (!selected || !predictionId || savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    setError(null);
    const pet = selected;
    try {
      const res = await aiApi.attachToPet(predictionId, pet.id);
      await Promise.resolve(invalidatePredictionQueries()).catch(() => {});
      if (String(prediction?.prediction_type || '').startsWith('breed')) {
        await Promise.resolve(invalidatePetsCache()).catch(() => {});
      }
      toast.success(`Added to ${possessive(pet.name)} health history`);
      onAttached?.(pet, res?.data?.prediction || null);
      savingRef.current = false;
      if (alive.current) setSaving(false);
      onClose?.();
      return;
    } catch (err) {
      // axiosClient rejects with a wrapped error that carries .status and .data.
      const status = err?.status ?? err?.response?.status;
      let msg;
      if (status === 409) {
        msg = 'This check is already saved to a pet.';
        Promise.resolve(invalidatePredictionQueries()).catch(() => {});
      } else if (status === 422) {
        msg = err?.data?.message || err?.response?.data?.message || getErrorMessage(err, "Couldn't add it. Please try again.");
      } else if (status === 404) {
        msg = "This check or pet wasn't found.";
      } else {
        msg = getErrorMessage(err, "Couldn't add it. Please try again.");
      }
      if (alive.current) setError(msg);
    }
    savingRef.current = false;
    if (alive.current) setSaving(false);
  };

  const p = theme.pastel.lavender;

  return (
    <SheetOverlay visible={visible} onRequestClose={close}>
      <View
        style={[
          styles.sheet,
          {
            backgroundColor: theme.card,
            borderColor: theme.border,
            borderTopLeftRadius: radius.xl,
            borderTopRightRadius: radius.xl,
            paddingBottom: space.xl + (tabBarHeight === undefined ? insets.bottom : 0),
          },
        ]}
      >
        <View style={[styles.handle, { backgroundColor: theme.borderStrong }]} />
        <View style={styles.headerRow}>
          <View style={[styles.bubble, { backgroundColor: p.bg }]}>
            <Ionicons name="add-circle-outline" size={20} color={p.fg} />
          </View>
          <View style={styles.flex}>
            <Text style={[type.h3, { color: theme.text }]} accessibilityRole="header">Add to a pet</Text>
            <Text style={[type.small, { color: theme.textSecondary }]}>
              {`Pick the ${species || 'pet'} this ${checkName} was for.`}
            </Text>
          </View>
          <IconButton name="close" variant="surface" size="sm" onPress={close} disabled={saving} accessibilityLabel="Close" />
        </View>

        <ScrollView style={styles.list} contentContainerStyle={styles.listContent} showsVerticalScrollIndicator={false}>
          {loading ? (
            <>
              <Skeleton height={64} radius={radius.md} />
              <Skeleton height={64} radius={radius.md} />
            </>
          ) : failed ? (
            <View style={[styles.infoRow, { backgroundColor: theme.errorSoft, borderRadius: radius.md }]}>
              <Ionicons name="cloud-offline-outline" size={16} color={theme.error} />
              <Text style={[type.small, styles.flex, { color: theme.error }]}>Couldn't load your pets.</Text>
              <Button title="Retry" icon="refresh" size="sm" variant="soft" onPress={refetch} />
            </View>
          ) : pets.length === 0 ? (
            <View style={[styles.infoRow, { backgroundColor: theme.surfaceAlt, borderRadius: radius.md }]}>
              <Ionicons name="paw-outline" size={16} color={theme.textMuted} />
              <Text style={[type.small, styles.flex, { color: theme.textSecondary }]}>
                {species ? `None of your pets is a ${species}.` : 'You have no cats or dogs yet.'}
              </Text>
            </View>
          ) : (
            <View accessibilityRole="radiogroup">
              {pets.map((pet) => {
                const on = String(pet.id) === String(selectedId);
                const caption = pet.breed || speciesLabel(aiSpecies(pet.species));
                return (
                  <Pressable
                    key={pet.id}
                    onPress={() => {
                      setSelectedId(pet.id);
                      setError(null);
                    }}
                    disabled={saving}
                    accessibilityRole="radio"
                    accessibilityState={{ checked: on, disabled: saving }}
                    accessibilityLabel={caption ? `${pet.name}, ${caption}` : pet.name}
                    style={({ pressed }) => [
                      styles.row,
                      {
                        borderRadius: radius.md,
                        borderColor: on ? theme.primary : theme.border,
                        backgroundColor: on ? p.bg : theme.surface,
                        opacity: pressed ? 0.8 : 1,
                      },
                    ]}
                  >
                    <Avatar uri={pet.avatar_url} name={pet.name} species={aiSpecies(pet.species)} size={40} />
                    <View style={styles.flex}>
                      <Text style={[type.bodyStrong, { color: theme.text }]} numberOfLines={1}>{pet.name}</Text>
                      {caption ? (
                        <Text style={[type.caption, { color: theme.textSecondary }]} numberOfLines={1}>{caption}</Text>
                      ) : null}
                    </View>
                    <View style={[styles.radio, { borderColor: on ? theme.primary : theme.borderStrong }]}>
                      {on ? <View style={[styles.radioDot, { backgroundColor: theme.primary }]} /> : null}
                    </View>
                  </Pressable>
                );
              })}
            </View>
          )}

          {error ? (
            <Text style={[type.small, styles.error, { color: theme.error }]} accessibilityLiveRegion="polite">
              {error}
            </Text>
          ) : null}
        </ScrollView>

        <Button
          title={selected ? `Add to ${selected.name}` : 'Add to pet'}
          icon="add-circle-outline"
          onPress={confirm}
          disabled={!selected || saving}
          loading={saving}
          fullWidth
          style={styles.confirm}
        />
      </View>
    </SheetOverlay>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  sheet: { paddingHorizontal: 20, paddingTop: 10, borderWidth: 1, borderBottomWidth: 0, flexShrink: 1 },
  handle: { width: 40, height: 5, borderRadius: 3, alignSelf: 'center', marginBottom: 14 },
  headerRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  bubble: { width: 44, height: 44, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
  list: { marginTop: 16, flexGrow: 0, flexShrink: 1 },
  listContent: { gap: 10 },
  infoRow: { flexDirection: 'row', alignItems: 'center', gap: 8, padding: 12 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 10, borderWidth: 1.5, marginBottom: 10 },
  radio: { width: 22, height: 22, borderRadius: 11, borderWidth: 2, alignItems: 'center', justifyContent: 'center' },
  radioDot: { width: 12, height: 12, borderRadius: 6 },
  error: { marginTop: 2 },
  confirm: { marginTop: 16 },
});
