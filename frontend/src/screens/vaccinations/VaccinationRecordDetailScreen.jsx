import React, { useState, useCallback } from 'react';
import { View, Text, StyleSheet, Alert, Image, Modal, Linking, Pressable } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import Animated from 'react-native-reanimated';

import { useTheme } from '../../context/ThemeContext';
import { useAuth } from '../../context/AuthContext';
import { vaccinationApi } from '../../api/index';
import {
  Screen, ScreenHeader, Card, Button, Badge, SectionTitle, Divider, EmptyState, ErrorState, IconButton,
  Skeleton, SkeletonText, FadeInView, AnimatedPressable, usePressScale, fadeIn, useToast,
} from '../../ui';
import { invalidateVaccinationQueries } from '../../utils/queryKeys';
import { refreshVaccineReminders } from '../../utils/vaccineReminders';
import { formatYmd, dueLabel, isIsoDate, todayYmd } from '../../utils/vaccineFormat';
import { errorMessage, localDateKey, useMountedRef, useSingleFlight } from '../../utils/screenHelpers';
import { possessive } from '../ai/checks';
import { withDr } from "../../utils/vetName";

const NOT_FOUND_MSG = 'This record no longer exists.';

// Whole days from today until a YYYY-MM-DD date (display only).
const daysUntil = (ymd) => {
  if (!isIsoDate(ymd)) return null;
  const ms = Date.parse(`${ymd}T00:00:00Z`) - Date.parse(`${todayYmd()}T00:00:00Z`);
  return Math.round(ms / 86400000);
};

// One labelled value with a pastel icon bubble (hidden when value is empty).
function InfoRow({ icon, label, value, tone = 'mint' }) {
  const { theme, type, radius } = useTheme();
  if (!value) return null;
  const p = theme.pastel[tone] || theme.pastel.mint;
  return (
    <View style={styles.row}>
      <View style={[styles.rowIcon, { backgroundColor: p.bg, borderRadius: radius.sm }]}>
        <Ionicons name={icon} size={16} color={p.fg} />
      </View>
      <Text style={[type.small, styles.rowLabel, { color: theme.textSecondary }]}>{label}</Text>
      <Text style={[type.bodyStrong, styles.rowValue, { color: theme.text }]}>{value}{' '}</Text>
    </View>
  );
}

// Big date tile used in the hero row.
function DateTile({ icon, label, value, meta, tone }) {
  const { theme, type, radius } = useTheme();
  const p = theme.pastel[tone] || theme.pastel.mint;
  return (
    <View style={[styles.tile, { backgroundColor: p.bg, borderColor: p.border, borderRadius: radius.lg }]}>
      <View style={styles.tileHead}>
        <Ionicons name={icon} size={15} color={p.fg} />
        <Text style={[type.caption, styles.flex, { color: p.fg }]}>{label}</Text>
      </View>
      <Text style={[type.title, { color: theme.text, marginTop: 6 }]}>{value}</Text>
      {meta ? <Text style={[type.caption, { color: theme.textSecondary, marginTop: 2 }]}>{meta}</Text> : null}
    </View>
  );
}

// Certificate thumbnail that scales on press and opens the full-screen viewer.
function CertificatePreview({ uri, onPress, onError }) {
  const { theme, type, radius } = useTheme();
  const { animatedStyle, handlers } = usePressScale(0.98);
  return (
    <AnimatedPressable
      onPress={onPress}
      {...handlers}
      accessibilityRole="imagebutton"
      accessibilityLabel="View certificate full screen"
      style={[styles.certFrame, { backgroundColor: theme.surfaceAlt, borderRadius: radius.md }, animatedStyle]}
    >
      <Image source={{ uri }} style={styles.cert} resizeMode="contain" onError={onError} />
      <View style={[styles.zoomPill, { backgroundColor: theme.surface, borderColor: theme.border }]}>
        <Ionicons name="expand-outline" size={13} color={theme.text} />
        <Text style={[type.caption, { color: theme.text }]}>Tap to enlarge{' '}</Text>
      </View>
    </AnimatedPressable>
  );
}

function DetailSkeleton() {
  const { theme, radius } = useTheme();
  return (
    <View accessibilityLabel="Loading record" accessibilityRole="progressbar">
      <View style={styles.tilesRow}>
        <View style={styles.flex}><Skeleton height={86} radius={radius.lg} /></View>
        <View style={styles.flex}><Skeleton height={86} radius={radius.lg} /></View>
      </View>
      <View style={[styles.skelCard, { backgroundColor: theme.card, borderColor: theme.border, borderRadius: radius.lg }]}>
        <SkeletonText lines={4} lineHeight={14} gap={14} />
      </View>
      <Skeleton height={200} radius={radius.lg} style={{ marginTop: 12 }} />
    </View>
  );
}

export default function VaccinationRecordDetailScreen({ navigation, route }) {
  const { theme, type, radius } = useTheme();
  const insets = useSafeAreaInsets();
  const { user, role } = useAuth();
  const toast = useToast();
  const { recordId, record: initial, petName, petSpecies } = route?.params || {};
  const [record, setRecord] = useState(initial || null);
  const [loading, setLoading] = useState(!initial);
  const [deleting, setDeleting] = useState(false);
  const [viewer, setViewer] = useState(false);
  const [imgError, setImgError] = useState(false);
  const [error, setError] = useState(null);
  const [reloadKey, setReloadKey] = useState(0);
  const mounted = useMountedRef();
  const guard = useSingleFlight();
  const id = recordId || initial?.id;

  useFocusEffect(
    useCallback(() => {
      let active = true;
      if (!id) {
        setLoading(false);
        return undefined;
      }
      vaccinationApi.getRecord(id)
        .then((res) => {
          if (!active) return;
          setRecord(res.data.vaccination);
          setImgError(false);
          setError(null);
        })
        .catch((e) => {
          if (active) setError(e.status === 404 ? NOT_FOUND_MSG : errorMessage(e, 'Could not load this record.'));
        })
        .finally(() => { if (active) setLoading(false); });
      return () => { active = false; };
    }, [id, reloadKey])
  );

  // Deleted elsewhere → don't keep showing (and offering Edit/Delete on) stale data.
  const notFound = error === NOT_FOUND_MSG;

  const retry = () => {
    // With a record on screen, a failed refresh retries in place (no skeleton).
    if (!record || notFound) setLoading(true);
    setError(null);
    setReloadKey((k) => k + 1);
  };

  // The backend enforces this too; here it only decides whether to show the buttons.
  const canEdit = record && (
    role === 'user' || role === 'admin'
    || (role === 'vet' && (record.added_by === user?.id || record.vet_id === user?.id))
  );

  const confirmDelete = () => {
    if (deleting) return;
    Alert.alert('Delete record?', `Delete this ${record.vaccine_name} record${record.certificate_url ? ' and its certificate photo' : ''}? This cannot be undone.`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: () => guard(async () => {
          setDeleting(true);
          try {
            await vaccinationApi.remove(record.id);
          } catch (e) {
            Alert.alert('Could not delete', errorMessage(e));
            if (mounted.current) setDeleting(false);
            return;
          }
          // The record is gone; cache / reminder refresh is best-effort.
          await invalidateVaccinationQueries().catch(() => {});
          refreshVaccineReminders(user?.id);
          toast.success(`${record.vaccine_name} record deleted`);
          if (mounted.current) navigation.goBack();
        }),
      },
    ]);
  };

  if (loading || !record || notFound) {
    return (
      <Screen>
        <ScreenHeader title="Vaccination record" subtitle={petName ? `${possessive(petName)} record` : undefined} />
        {loading ? <DetailSkeleton /> : (
          <EmptyState
            mascot={error ? 'oops' : 'cat'}
            tone={error ? undefined : 'butter'}
            title={notFound ? 'Record not found' : error ? 'Oops! Ruff moment.' : 'Record not available.'}
            message={error || 'This record could not be shown.'}
            action={(
              <View style={styles.emptyActions}>
                {id && !notFound ? <Button title="Try again" icon="refresh" onPress={retry} /> : null}
                <Button title="Back" icon="chevron-back" variant="secondary" onPress={() => navigation.goBack()} />
              </View>
            )}
          />
        )}
      </Screen>
    );
  }

  const nextDays = record.next_due_date ? daysUntil(record.next_due_date) : null;
  const nextOverdue = nextDays != null && nextDays < 0;

  return (
    <Screen>
      <ScreenHeader
        title={record.vaccine_name}
        subtitle={petName ? `${possessive(petName)} record` : undefined}
      />

      {error ? <ErrorState compact message={error} onRetry={retry} /> : null}

      {record.dose_number || record.certificate_url ? (
        <FadeInView from="fade" style={styles.doseRow}>
          {record.dose_number ? <Badge label={`Dose ${record.dose_number}`} icon="layers" tone="lavender" /> : null}
          {record.certificate_url ? <Badge label="Certificate" icon="document-attach" tone="sky" /> : null}
        </FadeInView>
      ) : null}

      {/* Hero: given / next due */}
      <View style={styles.tilesRow}>
        <FadeInView index={0} style={styles.flex}>
          <DateTile icon="checkmark-circle" label="Date given" value={formatYmd(record.administered_date)} tone="mint" />
        </FadeInView>
        <FadeInView index={1} style={styles.flex}>
          <DateTile
            icon={nextOverdue ? 'alert-circle' : 'alarm'}
            label="Next due"
            value={record.next_due_date ? formatYmd(record.next_due_date) : 'No next dose recorded'}
            meta={record.next_due_date ? dueLabel(nextDays) : canEdit ? 'Edit to add one' : null}
            tone={nextOverdue ? 'rose' : 'butter'}
          />
        </FadeInView>
      </View>

      {/* Details */}
      <Card index={2} padding={12}>
        <InfoRow icon="barcode-outline" label="Batch / lot" value={record.batch_number} tone="peach" />
        <InfoRow icon="business-outline" label="Clinic" value={record.clinic_name} tone="sky" />
        <InfoRow icon="medkit-outline" label="Vet" value={record.vet?.name ? withDr(record.vet.name) : null} tone="sky" />
        <InfoRow icon="person-outline" label="Added by" value={record.adder?.name || (record.added_by ? null : 'Unknown')} tone="mint" />
        <InfoRow icon="time-outline" label="Recorded on" value={record.created_at ? formatYmd(localDateKey(record.created_at)) : null} tone="mint" />
        {record.notes ? (
          <>
            <Divider />
            <View style={styles.notes}>
              <View style={styles.tileHead}>
                <Ionicons name="document-text-outline" size={15} color={theme.textSecondary} />
                <Text style={[type.smallStrong, { color: theme.textSecondary }]}>Notes{' '}</Text>
              </View>
              <Text style={[type.body, { color: theme.text, marginTop: 4 }]}>{record.notes}</Text>
            </View>
          </>
        ) : null}
      </Card>

      <SectionTitle title="Certificate" icon="document-attach-outline" />
      {record.certificate_url ? (
        <Card index={3}>
          {imgError ? (
            <View style={[styles.noPreview, { backgroundColor: theme.surfaceAlt, borderRadius: radius.md }]}>
              <Ionicons name="document-outline" size={22} color={theme.textMuted} />
              <Text style={[type.small, styles.flex, { color: theme.textSecondary }]}>Preview not available for this file.</Text>
            </View>
          ) : (
            <CertificatePreview uri={record.certificate_url} onPress={() => setViewer(true)} onError={() => setImgError(true)} />
          )}
          <Button
            title="Open original"
            iconRight="open-outline"
            variant="ghost"
            size="sm"
            onPress={() => Linking.openURL(record.certificate_url).catch(() => Alert.alert('Could not open', 'The certificate could not be opened.'))}
            style={styles.openBtn}
          />
        </Card>
      ) : (
        <FadeInView index={3}>
          <View style={[styles.noCert, { borderColor: theme.borderStrong, backgroundColor: theme.surfaceAlt, borderRadius: radius.lg }]}>
            <View style={[styles.noCertIcon, { backgroundColor: theme.pastel.lavender.bg }]}>
              <Ionicons name="image-outline" size={22} color={theme.pastel.lavender.fg} />
            </View>
            <Text style={[type.smallStrong, { color: theme.text, textAlign: 'center' }]}>No certificate photo attached.{' '}</Text>
            {canEdit ? (
              <Text style={[type.caption, { color: theme.textMuted, textAlign: 'center', marginTop: 2 }]}>
                Tap Edit to add a photo of the vaccination card.{' '}
              </Text>
            ) : null}
          </View>
        </FadeInView>
      )}

      {canEdit && (
        <FadeInView index={4} style={styles.actions}>
          <Button
            title="Edit"
            icon="create-outline"
            variant="secondary"
            style={styles.flex}
            onPress={() => navigation.navigate('VaccinationRecordForm', { petId: record.pet_id, petName, petSpecies, record })}
          />
          <Button title="Delete" icon="trash-outline" variant="danger" style={styles.flex} loading={deleting} onPress={confirmDelete} />
        </FadeInView>
      )}

      {/* Image viewer only - no text input inside, so an RN Modal is fine here. */}
      <Modal
        visible={viewer && !!record.certificate_url}
        transparent
        animationType="fade"
        statusBarTranslucent
        navigationBarTranslucent
        onRequestClose={() => setViewer(false)}
      >
        <Pressable
          style={styles.viewer}
          onPress={() => setViewer(false)}
          accessibilityRole="button"
          accessibilityLabel="Close certificate viewer"
        >
          <Animated.View entering={fadeIn(0, 200)} style={styles.viewerImgWrap}>
            <Image source={{ uri: record.certificate_url }} style={styles.viewerImg} resizeMode="contain" />
          </Animated.View>
          <Text style={[type.caption, styles.viewerHint]}>Tap anywhere to close{' '}</Text>
        </Pressable>
        <IconButton
          name="close"
          variant="surface"
          accessibilityLabel="Close"
          onPress={() => setViewer(false)}
          style={[styles.viewerClose, { top: insets.top + 12 }]}
        />
      </Modal>
    </Screen>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  doseRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: -4, marginBottom: 10 },
  tilesRow: { flexDirection: 'row', gap: 12, marginBottom: 6 },
  tile: { flex: 1, padding: 14, borderWidth: 1 },
  tileHead: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 8, paddingHorizontal: 4 },
  rowIcon: { width: 30, height: 30, alignItems: 'center', justifyContent: 'center' },
  rowLabel: { flex: 1 },
  rowValue: { flexShrink: 1, textAlign: 'right', maxWidth: '60%' },
  notes: { paddingHorizontal: 4, paddingTop: 10, paddingBottom: 4 },
  certFrame: { overflow: 'hidden' },
  cert: { width: '100%', height: 260 },
  zoomPill: {
    position: 'absolute', bottom: 10, right: 10, flexDirection: 'row', alignItems: 'center', gap: 4,
    paddingVertical: 5, paddingHorizontal: 10, borderRadius: 999, borderWidth: 1,
  },
  noPreview: { flexDirection: 'row', alignItems: 'center', gap: 10, padding: 14 },
  openBtn: { marginTop: 12, alignSelf: 'flex-start' },
  noCert: { alignItems: 'center', paddingVertical: 22, paddingHorizontal: 16, borderWidth: 1.5, borderStyle: 'dashed', marginVertical: 6 },
  noCertIcon: { width: 46, height: 46, borderRadius: 23, alignItems: 'center', justifyContent: 'center', marginBottom: 8 },
  actions: { flexDirection: 'row', gap: 10, marginTop: 20 },
  emptyActions: { gap: 10, alignItems: 'stretch', minWidth: 200 },
  skelCard: { padding: 16, borderWidth: 1, marginTop: 12 },
  viewer: { flex: 1, backgroundColor: 'rgba(0,0,0,0.92)', alignItems: 'center', justifyContent: 'center' },
  viewerImgWrap: { width: '100%', height: '85%' },
  viewerImg: { width: '100%', height: '100%' },
  viewerHint: { color: 'rgba(255,255,255,0.75)', marginTop: 8 },
  viewerClose: { position: 'absolute', right: 16 },
});
