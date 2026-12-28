import React, { useCallback, useEffect, useRef, useState } from 'react';
import { View, Text, StyleSheet, Pressable, Alert, Linking, KeyboardAvoidingView, Platform } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import Animated, {
  FadeIn, useAnimatedStyle, useSharedValue, withTiming,
} from 'react-native-reanimated';
import { useTheme } from '../context/ThemeContext';
import { useAuth } from '../context/AuthContext';
import { ocrApi, petApi } from '../api/index';
import { PetPicker } from '../components/PetPicker';
import { useCachedQuery } from '../hooks/useCachedQuery';
import { qk, TTL } from '../utils/queryKeys';
import {
  Screen, ScreenHeader, Button, Card, Input, Badge, Chip, EmptyState, PawIcon, PawSpinner,
  Skeleton, SkeletonCard, SkeletonText, SuccessBurst, enteringFor, popCute, useToast,
} from '../ui';
import {
  RECORD_TYPES, TEXT_FIELDS, OCR_STATUS, recordEmoji, formatDate, isIsoDate, visibleStructured,
  formatMedication, medsToText, textToMeds, labsToText, textToLabs, isPdfRecord,
} from '../utils/medicalRecords';
import { KEYBOARD_BEHAVIOR, errorMessage, useMountedRef, useSingleFlight } from '../utils/screenHelpers';
import { PAGE_AVOIDS_KEYBOARD } from '../ui/keyboardScroll';
import { rereadRecord } from '../services/rereadRecord';
import { toPendingRecord, useScanSaveStatus } from '../services/scanSync';
import { possessive } from './ai/checks';

const buildDraft = (record) => {
  const sd = visibleStructured(record?.structured_data);
  const fields = {};
  TEXT_FIELDS.forEach(({ key }) => { fields[key] = sd[key] != null ? String(sd[key]) : ''; });
  return {
    record_type: record?.record_type || 'Other',
    pet_id: record?.pet_id || '',
    vet_name: record?.vet_name || '',
    visit_date: record?.visit_date || '',
    summary: record?.summary || '',
    fields,
    medications: medsToText(sd.medications),
    vaccinations: Array.isArray(sd.vaccinations) ? sd.vaccinations.join(', ') : '',
    lab_results: labsToText(sd.lab_results),
  };
};

// "29.9 kg (66 lbs)" / "3200 g" / "12" -> kilograms, or null.
const weightToKg = (text) => {
  const m = /(\d+(?:[.,]\d+)?)\s*(kg|kgs|g|gm|grams?|lbs?|pounds?)?/i.exec(String(text || ''));
  if (!m) return null;
  const n = parseFloat(m[1].replace(',', '.'));
  const unit = (m[2] || 'kg').toLowerCase();
  if (unit.startsWith('lb') || unit.startsWith('pound')) return Math.round(n * 0.45359237 * 100) / 100;
  if (unit === 'g' || unit === 'gm' || unit.startsWith('gram')) return Math.round((n / 1000) * 100) / 100;
  return n;
};

// Icons for the structured fields (display only).
const FIELD_ICON = {
  visit_date: 'calendar-outline',
  vet_name: 'medkit-outline',
  pet_name: 'paw-outline',
  species: 'paw-outline',
  breed: 'ribbon-outline',
  age: 'hourglass-outline',
  sex: 'male-female-outline',
  weight: 'barbell-outline',
  owner_name: 'person-outline',
  clinic_name: 'business-outline',
  symptoms: 'thermometer-outline',
  diagnosis: 'clipboard-outline',
  follow_up_date: 'alarm-outline',
  follow_up: 'return-down-forward-outline',
  notes: 'document-text-outline',
};

// Card heading with a pastel icon bubble.
function SectionHeader({ icon, title, tone = 'sky', right }) {
  const { theme, type, radius } = useTheme();
  const p = theme.pastel[tone] || theme.pastel.sky;
  return (
    <View style={styles.sectionHeader}>
      <View style={[styles.sectionIcon, { backgroundColor: p.bg, borderRadius: radius.sm }]}>
        <Ionicons name={icon} size={17} color={p.fg} />
      </View>
      <Text style={[type.title, styles.flex, { color: theme.text }]} accessibilityRole="header">{title}</Text>
      {right}
    </View>
  );
}

// One extracted field as a small tile; `wide` tiles take the full row.
function FieldTile({ field, label, value, wide, index, animated = true }) {
  const { theme, type, radius } = useTheme();
  return (
    <Animated.View
      entering={animated ? enteringFor(index, { from: 'fade' }) : undefined}
      style={[
        styles.tile,
        wide ? styles.tileWide : styles.tileHalf,
        { backgroundColor: theme.surfaceAlt, borderRadius: radius.md },
      ]}
    >
      <View style={styles.tileLabelRow}>
        <Ionicons name={FIELD_ICON[field] || 'ellipse-outline'} size={13} color={theme.textMuted} />
        <Text style={[type.caption, styles.flex, { color: theme.textSecondary }]} numberOfLines={1}>{label}</Text>
      </View>
      <Text style={[type.bodyStrong, { color: theme.text }]} selectable>{value}</Text>
    </Animated.View>
  );
}

function SubHeading({ icon, title, tone }) {
  const { theme, type } = useTheme();
  const p = theme.pastel[tone] || theme.pastel.sky;
  return (
    <View style={styles.subHeading}>
      <Ionicons name={icon} size={15} color={p.fg} />
      <Text style={[type.smallStrong, styles.flex, { color: theme.text }]}>{title}</Text>
    </View>
  );
}

// Save status of a report that was read on the phone and is still uploading.
function SyncNotice({ state, message, onRetry, onDiscard }) {
  const { theme, type } = useTheme();
  const bad = state === 'failed' || state === 'dropped' || state === 'discarded';
  const tone = bad ? 'rose' : 'butter';
  const p = theme.pastel[tone];
  const text = {
    saving: 'Saving this record…',
    offline: "No connection right now. It will be saved to your records automatically when you're back online.",
    auth: 'It will be saved to your records after you sign in again.',
    failed: "Couldn't save this record. Try again, or discard it.",
    dropped: `This record couldn't be saved${message ? `: ${message}` : '.'}`,
    discarded: 'This record was discarded and will not be saved.',
  }[state];
  if (!text) return null;
  return (
    <Card tint={tone} index={1}>
      <View style={styles.notice} accessibilityLiveRegion="polite">
        {state === 'saving' ? (
          <PawSpinner size={20} color={p.fg} />
        ) : (
          <Ionicons name={bad ? 'alert-circle' : 'cloud-offline-outline'} size={22} color={p.fg} />
        )}
        <Text style={[type.small, styles.flex, { color: p.fg }]}>{text}</Text>
      </View>
      {state === 'offline' || state === 'failed' ? (
        <View style={styles.noticeActions}>
          <Button title="Retry" icon="refresh" size="sm" onPress={onRetry} />
          {state === 'failed' ? <Button title="Discard" icon="trash-outline" variant="secondary" size="sm" onPress={onDiscard} /> : null}
        </View>
      ) : null}
    </Card>
  );
}

export default function MedicalRecordDetailScreen({ navigation, route }) {
  const { theme, type, radius, space } = useTheme();
  const toast = useToast();
  const { user, role } = useAuth();
  const { recordId, record: initialRecord, justUploaded, pendingScanId } = route.params || {};
  // The user's own pets (same cache entry as PetPicker), to move a record.
  const petsQ = useCachedQuery(qk.pets(), () => petApi.getAll().then((res) => res?.data?.pets || []), { ttl: TTL.pets });
  // A report read on the phone whose upload is still queued (services/scanSync):
  // shown read-only from the local result until the saved record arrives.
  const [pendingId, setPendingId] = useState(pendingScanId || null);
  const sync = useScanSaveStatus(pendingId);
  const [record, setRecord] = useState(
    initialRecord || (pendingScanId && sync.entry ? toPendingRecord(sync.entry) : null),
  );
  const [loading, setLoading] = useState(!initialRecord && !pendingScanId);
  const [error, setError] = useState(null);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(() => buildDraft(initialRecord));
  const [saving, setSaving] = useState(false);
  const [reprocessing, setReprocessing] = useState(false);
  const [showRaw, setShowRaw] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [burst, setBurst] = useState(0);
  const mounted = useMountedRef();
  const guard = useSingleFlight();
  const chevron = useSharedValue(0);

  // Entrance once: the view/edit modes are keyed, so each Edit, Cancel or Save
  // remounts them. Only the first view plays the card and tile stagger; the
  // flag stays fixed while a mode is shown, because toggling Card's `animated`
  // on a mounted Card swaps its wrapper and would remount it.
  const viewAnim = useRef({ editing, animate: true });
  if (viewAnim.current.editing !== editing) viewAnim.current = { editing, animate: false };
  const animateView = viewAnim.current.animate;

  const id = recordId || initialRecord?.id;

  // Unsaved edits: Back and Cancel ask first (C4).
  const isDirty = editing && !!record && JSON.stringify(draft) !== JSON.stringify(buildDraft(record));
  const dirtyRef = useRef(false);
  dirtyRef.current = isDirty;
  useEffect(() => navigation.addListener('beforeRemove', (e) => {
    if (!dirtyRef.current) return;
    e.preventDefault();
    Alert.alert('Discard your changes?', "What you've entered won't be saved.", [
      { text: 'Keep editing', style: 'cancel' },
      { text: 'Discard', style: 'destructive', onPress: () => navigation.dispatch(e.data.action) },
    ]);
  }), [navigation]);
  const cancelEdit = () => {
    if (!dirtyRef.current) {
      setEditing(false);
      return;
    }
    Alert.alert('Discard your changes?', "What you've entered won't be saved.", [
      { text: 'Keep editing', style: 'cancel' },
      { text: 'Discard', style: 'destructive', onPress: () => setEditing(false) },
    ]);
  };

  // The list of records: back to it when it is right below, otherwise open it.
  const openRecords = () => {
    const st = navigation.getState?.();
    const below = st && st.index > 0 ? st.routes[st.index - 1] : null;
    if (below?.name === 'MedicalRecords') navigation.goBack();
    else navigation.replace('MedicalRecords', { initialTab: 'history' });
  };

  const load = useCallback(async () => {
    if (!id) {
      setLoading(false);
      return;
    }
    try {
      const res = await ocrApi.getRecord(id);
      if (!mounted.current) return;
      setRecord(res.data.record);
      setError(null);
    } catch (err) {
      if (mounted.current) setError(err.status === 404 ? 'This record no longer exists.' : errorMessage(err, "Couldn't load this record."));
    } finally {
      if (mounted.current) setLoading(false);
    }
  }, [id, mounted]);

  useEffect(() => { load(); }, [load]);

  // Background save finished: swap in the saved record (editing, re-run OCR
  // and the original document then work as usual).
  const savedRecord = sync.state === 'saved' ? sync.outcome?.data?.record : null;
  useEffect(() => {
    if (!pendingId || !savedRecord?.id) return;
    setRecord(savedRecord);
    setPendingId(null);
    setBurst((n) => n + 1);
    navigation.setParams({ recordId: savedRecord.id, record: savedRecord, pendingScanId: undefined });
  }, [pendingId, savedRecord, navigation]);
  // Opened from the list before the local copy was passed in.
  useEffect(() => {
    if (pendingId && !record && sync.entry) setRecord(toPendingRecord(sync.entry));
  }, [pendingId, record, sync.entry]);

  // A freshly scanned report gets a small celebration on the "saved" banner.
  useEffect(() => {
    if (!justUploaded) return undefined;
    const t = setTimeout(() => setBurst((n) => n + 1), 450);
    return () => clearTimeout(t);
  }, [justUploaded]);

  useEffect(() => {
    chevron.value = withTiming(showRaw ? 1 : 0, { duration: 220 });
  }, [showRaw, chevron]);
  const chevronStyle = useAnimatedStyle(() => ({ transform: [{ rotate: `${chevron.value * 180}deg` }] }));

  const retry = () => { setLoading(true); setError(null); load(); };

  const startEdit = () => { setDraft(buildDraft(record)); setEditing(true); };
  const setField = (key, value) => setDraft((d) => ({ ...d, fields: { ...d.fields, [key]: value } }));

  const save = () => guard(async () => {
    if (draft.visit_date && !isIsoDate(draft.visit_date.trim())) {
      return Alert.alert('Check the visit date', 'Use YYYY-MM-DD, for example 2026-03-14.');
    }
    if (draft.fields.follow_up_date && !isIsoDate(draft.fields.follow_up_date.trim())) {
      return Alert.alert('Check the follow-up date', 'Use YYYY-MM-DD, for example 2026-03-14.');
    }
    // Start from the existing structured data so unknown keys (e.g. _meta) survive.
    const structured = { ...(record.structured_data || {}) };
    TEXT_FIELDS.forEach(({ key }) => {
      const v = (draft.fields[key] || '').trim();
      if (v) structured[key] = v; else delete structured[key];
    });
    const kg = structured.weight ? weightToKg(structured.weight) : null;
    if (kg != null) structured.weight_kg = kg; else delete structured.weight_kg;
    const meds = textToMeds(draft.medications);
    if (meds.length) structured.medications = meds; else delete structured.medications;
    const vacc = draft.vaccinations.split(',').map((v) => v.trim()).filter(Boolean);
    if (vacc.length) structured.vaccinations = vacc; else delete structured.vaccinations;
    const labs = textToLabs(draft.lab_results);
    if (Object.keys(labs).length) structured.lab_results = labs; else delete structured.lab_results;

    // Only send pet_id when the user picked a different pet (or No pet).
    const oldPetId = record.pet_id || '';
    const newPetId = draft.pet_id || '';
    const petChanged = newPetId !== oldPetId;
    const oldPetName = record.pet?.name;

    setSaving(true);
    try {
      const body = {
        record_type: draft.record_type,
        vet_name: draft.vet_name.trim() || null,
        visit_date: draft.visit_date.trim() || null,
        summary: draft.summary.trim() || null,
        structured_data: structured,
      };
      if (petChanged) body.pet_id = newPetId || null;
      const res = await ocrApi.updateRecord(record.id, body);
      if (!mounted.current) return undefined;
      const saved = res.data.record;
      setRecord(saved);
      setEditing(false);
      if (petChanged && saved?.pet?.name) toast.success(`Moved to ${possessive(saved.pet.name)} records`);
      else if (petChanged && !saved?.pet_id && oldPetName) toast.success(`Removed from ${possessive(oldPetName)} records`);
      else toast.success('Record updated');
    } catch (err) {
      Alert.alert("Couldn't save your changes", errorMessage(err));
    } finally {
      if (mounted.current) setSaving(false);
    }
    return undefined;
  });

  // Downloads the report and reads it on the phone again.
  const reprocess = () => guard(async () => {
    setReprocessing(true);
    try {
      const updated = await rereadRecord(record);
      if (mounted.current && updated) setRecord(updated);
    } catch (err) {
      if (!mounted.current) return;
      if (err.code === 'no_text') {
        Alert.alert("We couldn't read the text", 'No readable text was found in the report. Tap Edit to fill in the details by hand.');
      } else {
        Alert.alert("Couldn't read it again", errorMessage(err));
      }
    } finally {
      if (mounted.current) setReprocessing(false);
    }
  });

  const confirmDelete = () => {
    Alert.alert('Delete this record?', 'This record and its vet report will be deleted for good.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: () => guard(async () => {
          setDeleting(true);
          try {
            await ocrApi.deleteRecord(record.id);
            toast.success('Record deleted');
            if (mounted.current) navigation.goBack();
          } catch (err) {
            Alert.alert("Couldn't delete the record", errorMessage(err));
            if (mounted.current) setDeleting(false);
          }
        }),
      },
    ]);
  };

  const openDocument = () => {
    if (!record?.document_url) return;
    Linking.openURL(record.document_url).catch(() => Alert.alert("Couldn't open the vet report", 'Try again in a moment.'));
  };

  const headerTitle = record?.pet?.name ? `${possessive(record.pet.name)} record` : 'Medical record';

  if (loading) {
    return (
      <Screen scroll={false}>
        <ScreenHeader title={headerTitle} compact />
        <View style={[styles.skeletonHero, { backgroundColor: theme.card, borderColor: theme.border, borderRadius: radius.lg }]}>
          <Skeleton width={56} height={56} radius={radius.md} />
          <View style={[styles.flex, { gap: space.sm }]}>
            <Skeleton width="55%" height={18} />
            <Skeleton width="80%" height={12} />
          </View>
        </View>
        <SkeletonCard />
        <SkeletonText lines={4} style={{ marginTop: space.lg }} />
      </Screen>
    );
  }
  if (!record) {
    // A queued scan that is no longer on this device (synced in an earlier
    // session, or discarded) has nothing local to show.
    const syncedEarlier = Boolean(pendingId) && !sync.entry;
    return (
      <Screen>
        <ScreenHeader title={headerTitle} compact />
        <EmptyState
          mascot="oops"
          title={syncedEarlier ? 'This record is no longer waiting' : error || 'Record not found'}
          message={syncedEarlier
            ? "It has been saved or discarded. You'll find saved records in your medical records."
            : 'The record may have been deleted, or the connection dropped.'}
          action={(
            <View style={styles.emptyActions}>
              <Button title="Open medical records" icon="folder-open-outline" size="sm" onPress={openRecords} />
              {id ? <Button title="Try again" icon="refresh" variant="secondary" size="sm" onPress={retry} /> : null}
            </View>
          )}
        />
      </Screen>
    );
  }

  const sd = visibleStructured(record.structured_data);
  const meta = record.structured_data?._meta || {};
  const status = OCR_STATUS[record.ocr_status] || OCR_STATUS.completed;
  // Not saved yet: read-only until the queued upload completes.
  const isPending = Boolean(pendingId);
  const syncState = isPending ? sync.state : null;
  const SYNC_BADGE = {
    saving: { label: 'SAVING…', status: 'pending' },
    offline: { label: 'WAITING FOR CONNECTION', status: 'pending' },
    auth: { label: 'WAITING FOR CONNECTION', status: 'pending' },
    failed: { label: 'NOT SAVED', status: 'failed' },
    dropped: { label: 'NOT SAVED', status: 'failed' },
    discarded: { label: 'DISCARDED', status: 'failed' },
  };
  const heroBadge = (isPending && SYNC_BADGE[syncState]) || status;
  const confirmDiscard = () => {
    Alert.alert('Discard this record?', "This vet report hasn't been saved yet. It will be removed from this phone and won't be added to your records.", [
      { text: 'Keep it', style: 'cancel' },
      { text: 'Discard', style: 'destructive', onPress: () => { if (sync.discard()) navigation.goBack(); } },
    ]);
  };
  const textRows = TEXT_FIELDS.filter(({ key }) => sd[key]);
  const meds = Array.isArray(sd.medications) ? sd.medications : [];
  const vaccs = Array.isArray(sd.vaccinations) ? sd.vaccinations : [];
  const labs = sd.lab_results && typeof sd.lab_results === 'object' ? Object.entries(sd.lab_results) : [];
  const hasStructured = textRows.length || meds.length || vaccs.length || labs.length;

  // Short fields go in a two-column grid, long ones get a full row.
  const tiles = [
    record.visit_date ? { field: 'visit_date', label: 'Visit date', value: formatDate(record.visit_date) } : null,
    record.vet_name ? { field: 'vet_name', label: 'Veterinarian', value: record.vet_name } : null,
    ...textRows.map(({ key, label, multiline }) => ({
      field: key,
      label,
      value: key === 'follow_up_date' ? formatDate(sd[key]) : String(sd[key]),
      wide: !!multiline || String(sd[key]).length > 22,
    })),
  ].filter(Boolean);
  // One note after saving: where the record now lives.
  const recordsName = record.pet?.name ? `${possessive(record.pet.name)} medical records` : 'your medical records';
  const stillSaving = isPending && (!syncState || syncState === 'saving');
  const showSavedNote = justUploaded && (!isPending || stillSaving);
  // Moving the record: only between the user's own pets (a vet editing a
  // client's pet record does not get the choice). Unlinking is for the person
  // who added it, or an admin, as the server only allows them.
  const myPets = petsQ.data || [];
  const canMovePet = !record.pet_id || myPets.some((p) => p.id === record.pet_id);
  const canUnlinkPet = (!!user?.id && record.user_id === user.id) || role === 'admin';

  return (
    <KeyboardAvoidingView style={[styles.flex, { backgroundColor: theme.background }]} behavior={KEYBOARD_BEHAVIOR} enabled={PAGE_AVOIDS_KEYBOARD}>
      <Screen keyboard={false}>
        <ScreenHeader title={headerTitle} compact />

        <Card tint="sky" index={0}>
          <View style={styles.hero}>
            <View style={[styles.heroEmoji, { backgroundColor: theme.surface, borderRadius: radius.md }]}>
              <Text style={styles.heroEmojiText}>{recordEmoji(record.record_type)}</Text>
            </View>
            <View style={styles.flex}>
              <Text style={[type.h2, { color: theme.text }]} accessibilityRole="header">{record.record_type || 'Medical record'}</Text>
              <View style={styles.heroMeta}>
                <Ionicons name={record.pet?.name ? 'paw' : 'folder-open-outline'} size={13} color={theme.pastel.sky.fg} />
                <Text style={[type.small, styles.flex, { color: theme.textSecondary }]} numberOfLines={1}>
                  {record.pet?.name ? record.pet.name : 'No pet'}
                  {record.visit_date ? `  ·  ${formatDate(record.visit_date)}` : ''}
                </Text>
              </View>
              {record.vet_name ? (
                <View style={styles.heroMeta}>
                  <Ionicons name="medkit-outline" size={13} color={theme.pastel.sky.fg} />
                  <Text style={[type.small, styles.flex, { color: theme.textSecondary }]} numberOfLines={1}>{record.vet_name}</Text>
                </View>
              ) : null}
            </View>
          </View>
          <Badge label={heroBadge.label} status={heroBadge.status} dot style={{ marginTop: space.md }} />
        </Card>

        {/* Saving problems only (offline, sign in, failed); "saving" is the note below */}
        {isPending && syncState && syncState !== 'saving' && (
          <SyncNotice state={syncState} message={sync.message} onRetry={sync.retry} onDiscard={confirmDiscard} />
        )}

        {showSavedNote && (
          <Card tint="mint" index={1}>
            <View style={styles.notice} accessibilityLiveRegion="polite">
              <View style={styles.noticeIconWrap} collapsable={false}>
                {stillSaving ? (
                  <PawSpinner size={20} color={theme.pastel.mint.fg} />
                ) : (
                  <Animated.View entering={popCute(160)} style={[styles.noticeIcon, { backgroundColor: theme.primary }]}>
                    <Ionicons name="checkmark" size={18} color={theme.onPrimary} />
                  </Animated.View>
                )}
                <SuccessBurst play={stillSaving ? 0 : burst} size={110} />
              </View>
              <Text style={[type.small, styles.flex, { color: theme.pastel.mint.fg }]}>
                {stillSaving ? `Saving to ${recordsName}…` : `Saved to ${recordsName}`}
              </Text>
            </View>
            {!stillSaving ? (
              <Button title="See all records" icon="folder-open-outline" variant="secondary" size="sm" onPress={openRecords} style={styles.noticeBtn} />
            ) : null}
          </Card>
        )}

        {record.ocr_status === 'failed' && (
          <Card tint="rose" index={1}>
            <View style={styles.notice}>
              <Ionicons name="alert-circle" size={22} color={theme.pastel.rose.fg} />
              <Text style={[type.small, styles.flex, { color: theme.pastel.rose.fg }]}>
                {isPending
                  ? "We couldn't read the text. Once it's saved, try reading it again, or tap Edit to fill it in."
                  : "We couldn't read the text. Try reading it again, or tap Edit to fill it in."}
              </Text>
            </View>
            <Button title="Read again" icon="refresh" onPress={reprocess} loading={reprocessing} disabled={isPending} size="sm" style={styles.noticeBtn} />
          </Card>
        )}

        {!editing ? (
          <Animated.View key="view" entering={FadeIn.duration(240)}>
            <Card index={2} animated={animateView}>
              <SectionHeader icon="reader-outline" title="Summary" tone="sky" />
              <Text style={[type.body, { color: record.summary ? theme.text : theme.textMuted }]}>
                {record.summary || 'No summary available yet.'}
              </Text>
            </Card>

            <Card index={3} animated={animateView}>
              <SectionHeader
                icon="list-outline"
                title="Details"
                tone="lavender"
                right={hasStructured ? <Badge label={`${tiles.length + meds.length + vaccs.length + labs.length} items`} tone="lavender" size="sm" style={styles.countBadge} /> : null}
              />
              {!hasStructured ? (
                <View style={[styles.noFields, { backgroundColor: theme.surfaceAlt, borderRadius: radius.md }]}>
                  <PawIcon size={18} color={theme.textMuted} />
                  <Text style={[type.small, styles.flex, { color: theme.textSecondary }]}>
                    No details were read from the report. Tap Edit to add them.
                  </Text>
                </View>
              ) : (
                <View style={styles.grid}>
                  {tiles.map((t, i) => (
                    <FieldTile key={t.field} index={i} animated={animateView} field={t.field} label={t.label} value={t.value} wide={t.wide} />
                  ))}
                </View>
              )}
              {meds.length > 0 && (
                <View style={styles.listBlock}>
                  <SubHeading icon="medical" title="Medications" tone="peach" />
                  {meds.map((m, i) => (
                    <View
                      key={`${m.name}-${i}`}
                      style={[styles.medItem, { backgroundColor: theme.pastel.peach.bg, borderColor: theme.pastel.peach.border, borderRadius: radius.md }]}
                    >
                      <View style={[styles.medIcon, { backgroundColor: theme.surface }]}>
                        <Ionicons name="medical-outline" size={16} color={theme.pastel.peach.fg} />
                      </View>
                      <View style={styles.flex}>
                        <Text style={[type.bodyStrong, { color: theme.text }]}>{m.name || formatMedication(m)}</Text>
                        <Text style={[type.caption, { color: theme.textSecondary }]}>
                          {[m.dosage, m.frequency, m.duration && `for ${m.duration}`].filter(Boolean).join(' · ') || 'Dosage not specified'}
                        </Text>
                      </View>
                    </View>
                  ))}
                </View>
              )}
              {vaccs.length > 0 && (
                <View style={styles.listBlock}>
                  <SubHeading icon="shield-checkmark-outline" title="Vaccinations" tone="butter" />
                  <View style={styles.chips}>
                    {vaccs.map((v, i) => <Badge key={`${v}-${i}`} label={String(v)} tone="butter" icon="shield-checkmark" />)}
                  </View>
                </View>
              )}
              {labs.length > 0 && (
                <View style={styles.listBlock}>
                  <SubHeading icon="flask-outline" title="Lab results" tone="lavender" />
                  <View style={[styles.labTable, { borderColor: theme.border, borderRadius: radius.md }]}>
                    {labs.map(([k, v], i) => (
                      <View
                        key={k}
                        style={[styles.labRow, { backgroundColor: i % 2 ? theme.surfaceAlt : theme.card }]}
                      >
                        <Text style={[type.small, styles.labKey, { color: theme.textSecondary }]}>{k}</Text>
                        <Text style={[type.smallStrong, styles.labVal, { color: theme.text }]} selectable>{String(v)}</Text>
                      </View>
                    ))}
                  </View>
                </View>
              )}
            </Card>

            {record.extracted_text ? (
              <Card index={4} animated={animateView}>
                <Pressable
                  onPress={() => setShowRaw((s) => !s)}
                  style={styles.rawToggle}
                  accessibilityRole="button"
                  accessibilityState={{ expanded: showRaw }}
                  accessibilityLabel={showRaw ? 'Hide text from the report' : 'Show text from the report'}
                >
                  <View style={[styles.sectionIcon, { backgroundColor: theme.surfaceAlt, borderRadius: radius.sm }]}>
                    <Ionicons name="code-slash-outline" size={16} color={theme.textSecondary} />
                  </View>
                  <Text style={[type.title, styles.flex, { color: theme.text }]}>{showRaw ? 'Hide text from the report' : 'Show text from the report'}</Text>
                  <Animated.View style={chevronStyle}>
                    <Ionicons name="chevron-down" size={16} color={theme.primary} />
                  </Animated.View>
                </Pressable>
                {showRaw && (
                  <Animated.View entering={FadeIn.duration(220)} style={[styles.textBox, { backgroundColor: theme.surfaceAlt, borderRadius: radius.md }]}>
                    <Text selectable style={[styles.rawText, { color: theme.text }]}>{record.extracted_text}</Text>
                  </Animated.View>
                )}
              </Card>
            ) : null}

            <View style={styles.actions}>
              <Button title="Edit" icon="create-outline" size="sm" onPress={startEdit} disabled={isPending} style={styles.actionBtn} />
              {record.document_url ? (
                <Button
                  title={isPdfRecord(record) ? 'Open PDF' : 'Open original'}
                  icon={isPdfRecord(record) ? 'document-outline' : 'image-outline'}
                  variant="secondary"
                  size="sm"
                  onPress={openDocument}
                  style={styles.actionBtn}
                />
              ) : null}
            </View>
            {record.ocr_status !== 'failed' && record.document_url ? (
              <Button
                title="Read again"
                icon="refresh"
                variant="ghost"
                onPress={() => Alert.alert('Read the report again?', 'The details and summary will be replaced with a fresh read of the vet report.', [
                  { text: 'Cancel', style: 'cancel' },
                  { text: 'Read again', onPress: reprocess },
                ])}
                loading={reprocessing}
                fullWidth
                style={{ marginBottom: space.sm }}
              />
            ) : null}
            {!isPending ? (
              <Button title="Delete record" icon="trash-outline" variant="danger" onPress={confirmDelete} loading={deleting} disabled={reprocessing} fullWidth />
            ) : syncState && syncState !== 'saving' && syncState !== 'dropped' && syncState !== 'discarded' ? (
              <Button title="Discard" icon="trash-outline" variant="danger" onPress={confirmDiscard} fullWidth />
            ) : null}
            {meta.pages ? (
              <View style={styles.metaRow}>
                <PawIcon size={12} color={theme.textMuted} />
                <Text style={[type.caption, { color: theme.textMuted }]}>
                  {meta.pages} page{meta.pages === 1 ? '' : 's'} read{meta.confidence != null ? ` · ${Math.round(meta.confidence * 100)}% read confidence` : ''}{' '}
                </Text>
              </View>
            ) : null}
          </Animated.View>
        ) : (
          <Animated.View key="edit" entering={FadeIn.duration(240)}>
            <Card>
              <SectionHeader icon="create-outline" title="Edit record" tone="mint" />
              {canMovePet ? (
                <View style={styles.petBlock}>
                  <PetPicker
                    label="Pet"
                    value={draft.pet_id}
                    onChange={(petId) => setDraft((d) => ({ ...d, pet_id: petId || '' }))}
                    optional={canUnlinkPet}
                    noneLabel="No pet"
                  />
                  <Text style={[type.caption, styles.petCaption, { color: theme.textMuted }]}>
                    {record.pet?.name ? `Now in ${possessive(record.pet.name)} records` : 'Not linked to a pet'}
                  </Text>
                </View>
              ) : null}
              <Text style={[type.smallStrong, styles.fieldLabel, { color: theme.textSecondary }]}>Record type</Text>
              <View style={styles.chips}>
                {RECORD_TYPES.map((t) => (
                  <Chip
                    key={t.key}
                    label={`${t.emoji} ${t.key}`}
                    size="sm"
                    selected={draft.record_type === t.key}
                    onPress={() => setDraft((d) => ({ ...d, record_type: t.key }))}
                    accessibilityLabel={t.key}
                  />
                ))}
              </View>
              <Input label="Vet name" leftIcon="medkit-outline" value={draft.vet_name} onChangeText={(v) => setDraft((d) => ({ ...d, vet_name: v }))} autoCapitalize="words" />
              <Input label="Visit date" placeholder="YYYY-MM-DD" leftIcon="calendar-outline" value={draft.visit_date} onChangeText={(v) => setDraft((d) => ({ ...d, visit_date: v }))} />
              <Input label="Summary" value={draft.summary} onChangeText={(v) => setDraft((d) => ({ ...d, summary: v }))} multiline numberOfLines={4} autoCapitalize="sentences" style={styles.lastInput} />
            </Card>
            <Card>
              <SectionHeader icon="list-outline" title="Details" tone="lavender" />
              {TEXT_FIELDS.map(({ key, label, multiline, placeholder }) => (
                <Input
                  key={key}
                  label={label}
                  placeholder={placeholder}
                  leftIcon={multiline ? undefined : FIELD_ICON[key]}
                  value={draft.fields[key]}
                  onChangeText={(v) => setField(key, v)}
                  multiline={multiline}
                  numberOfLines={multiline ? 3 : 1}
                  autoCapitalize="sentences"
                />
              ))}
              <Input
                label="Medications, one per line"
                placeholder="Amoxicillin | 250 mg | twice daily | 7 days"
                value={draft.medications}
                onChangeText={(v) => setDraft((d) => ({ ...d, medications: v }))}
                multiline
                numberOfLines={4}
                autoCapitalize="sentences"
              />
              <Input
                label="Vaccinations, separated by commas"
                placeholder="Rabies, DHPP"
                leftIcon="shield-checkmark-outline"
                value={draft.vaccinations}
                onChangeText={(v) => setDraft((d) => ({ ...d, vaccinations: v }))}
                autoCapitalize="words"
              />
              <Input
                label="Lab results, one per line"
                placeholder="Hemoglobin: 14.2 g/dL"
                value={draft.lab_results}
                onChangeText={(v) => setDraft((d) => ({ ...d, lab_results: v }))}
                multiline
                numberOfLines={3}
                style={styles.lastInput}
              />
            </Card>
            <View style={styles.actions}>
              <Button title="Cancel" variant="secondary" onPress={cancelEdit} style={styles.flex} disabled={saving} />
              <Button title="Save" icon="checkmark-circle" onPress={save} loading={saving} style={styles.flex} />
            </View>
          </Animated.View>
        )}
      </Screen>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  countBadge: { alignSelf: 'center' },
  flex: { flex: 1 },
  emptyActions: { flexDirection: 'row', gap: 10, flexWrap: 'wrap', justifyContent: 'center' },
  skeletonHero: { flexDirection: 'row', alignItems: 'center', gap: 14, padding: 16, borderWidth: 1, marginVertical: 6 },
  hero: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  heroEmoji: { width: 60, height: 60, alignItems: 'center', justifyContent: 'center' },
  heroEmojiText: { fontSize: 30 },
  heroMeta: { flexDirection: 'row', alignItems: 'center', gap: 5, marginTop: 3 },
  notice: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  noticeIconWrap: { width: 34, height: 34, alignItems: 'center', justifyContent: 'center' },
  noticeIcon: { width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center' },
  noticeBtn: { alignSelf: 'flex-start', marginTop: 12 },
  noticeActions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 12 },
  sectionHeader: { flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 12 },
  sectionIcon: { width: 32, height: 32, alignItems: 'center', justifyContent: 'center' },
  noFields: { flexDirection: 'row', alignItems: 'center', gap: 8, padding: 12 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  tile: { padding: 10 },
  tileHalf: { flexBasis: '46%', flexGrow: 1 },
  tileWide: { flexBasis: '100%' },
  tileLabelRow: { flexDirection: 'row', alignItems: 'center', gap: 4, marginBottom: 3 },
  listBlock: { marginTop: 16 },
  subHeading: { flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 8 },
  medItem: { flexDirection: 'row', alignItems: 'center', gap: 10, padding: 10, marginBottom: 6, borderWidth: 1 },
  medIcon: { width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center' },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 12 },
  labTable: { borderWidth: 1, overflow: 'hidden' },
  labRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 9, paddingHorizontal: 12 },
  labKey: { flex: 2 },
  labVal: { flex: 3, textAlign: 'right' },
  fieldLabel: { marginBottom: 8 },
  petBlock: { marginBottom: 14 },
  petCaption: { marginTop: -6, marginLeft: 2 },
  lastInput: { marginBottom: 0 },
  rawToggle: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  textBox: { padding: 12, marginTop: 12 },
  rawText: { fontSize: 12, lineHeight: 18, fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace' },
  actions: { flexDirection: 'row', gap: 10, marginTop: 10, marginBottom: 10 },
  // Compact text so 'Open Original' stays on one line on narrow phones; 44dp keeps a comfy tap target.
  actionBtn: { flex: 1, minHeight: 44 },
  metaRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, marginTop: 14 },
});
