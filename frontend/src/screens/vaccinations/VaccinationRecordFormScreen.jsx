import React, { useState, useEffect, useRef, useCallback } from 'react';
import { View, Text, StyleSheet, Alert, Image, KeyboardAvoidingView } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import Animated, { FadeIn } from 'react-native-reanimated';
import * as ImagePicker from 'expo-image-picker';

import { useTheme } from '../../context/ThemeContext';
import { useAuth } from '../../context/AuthContext';
import { vaccinationApi } from '../../api/index';
import {
  Screen, ScreenHeader, Card, Button, Input, Chip, FadeInView, AnimatedPressable, usePressScale, useToast,
  enter, exitFade, fadeIn,
} from '../../ui';
import { invalidateVaccinationQueries } from '../../utils/queryKeys';
import { refreshVaccineReminders } from '../../utils/vaccineReminders';
import { todayYmd, isIsoDate, shiftYmd, formatYmd } from '../../utils/vaccineFormat';
import { KEYBOARD_BEHAVIOR, errorMessage, useMountedRef } from '../../utils/screenHelpers';
import { possessive } from '../ai/checks';
import { useRegion } from '../../hooks/useRegion';
import { clinicPlaceholder } from '../../utils/phone';

const MAX_FILE_BYTES = 20 * 1024 * 1024;

// The server says "administered date"; the form calls it "Date given".
const friendlySaveError = (msg) =>
  String(msg || '')
    .replace(/^administered[ _]date/i, 'Date given')
    .replace(/administered[ _]date/gi, 'date given');

const imageOptions = {
  mediaTypes: ['images'],
  quality: 0.8,
  // iOS: hand us a JPEG instead of HEIC.
  preferredAssetRepresentationMode: ImagePicker.UIImagePickerPreferredAssetRepresentationMode?.Compatible,
};

// Small heading inside a form card: pastel icon bubble + title + hint.
function FormSection({ icon, tone = 'mint', title, hint }) {
  const { theme, type, radius } = useTheme();
  const p = theme.pastel[tone] || theme.pastel.mint;
  return (
    <View style={styles.sectionHead}>
      <View style={[styles.sectionIcon, { backgroundColor: p.bg, borderRadius: radius.sm }]}>
        <Ionicons name={icon} size={17} color={p.fg} />
      </View>
      <View style={styles.flex}>
        <Text style={[type.title, { color: theme.text }]}>{title}</Text>
        {hint ? <Text style={[type.caption, { color: theme.textMuted }]}>{hint}</Text> : null}
      </View>
    </View>
  );
}

// Tappable "use the suggested date" banner with press feedback.
function SuggestionBanner({ suggestion, applied, onPress }) {
  const { theme, type, radius } = useTheme();
  const { animatedStyle, handlers } = usePressScale(0.98);
  return (
    <Animated.View entering={enter()} exiting={exitFade()}>
      <AnimatedPressable
        onPress={onPress}
        {...handlers}
        accessibilityRole="button"
        accessibilityLabel={`Use suggested date ${formatYmd(suggestion.next_due_date)}`}
        style={[
          styles.suggestBox,
          { backgroundColor: theme.pastel.butter.bg, borderColor: theme.pastel.butter.border, borderRadius: radius.md },
          animatedStyle,
        ]}
      >
        <Ionicons name="bulb" size={18} color={theme.pastel.butter.fg} />
        <View style={styles.flex}>
          <Text style={[type.small, { color: theme.text }]}>
            Suggested: <Text style={[type.smallStrong, { color: theme.text }]}>{formatYmd(suggestion.next_due_date)}</Text>
            {suggestion.dose_label ? ` (${suggestion.dose_label})` : ''}
          </Text>
          {!applied ? (
            <Text style={[type.caption, { color: theme.pastel.butter.fg, marginTop: 2 }]}>Tap to use</Text>
          ) : null}
        </View>
        {applied ? <Ionicons name="checkmark-circle" size={18} color={theme.success} /> : null}
      </AnimatedPressable>
    </Animated.View>
  );
}

export default function VaccinationRecordFormScreen({ navigation, route }) {
  const { theme, type, radius, shadow } = useTheme();
  const { user } = useAuth();
  const toast = useToast();
  const { country } = useRegion();
  const { petId, petName, vaccineName, record } = route?.params || {};
  const editing = Boolean(record?.id);
  const petLabel = petName || 'your pet';

  const [form, setForm] = useState(() => ({
    vaccine_name: record?.vaccine_name || vaccineName || '',
    dose_number: record?.dose_number ? String(record.dose_number) : '',
    administered_date: record?.administered_date || todayYmd(),
    next_due_date: record?.next_due_date || '',
    batch_number: record?.batch_number || '',
    clinic_name: record?.clinic_name || '',
    notes: record?.notes || '',
  }));
  const [names, setNames] = useState([]);
  const [suggestion, setSuggestion] = useState(null);
  const [certificate, setCertificate] = useState(null); // newly picked { uri, name, type }
  const [removeCert, setRemoveCert] = useState(false);
  const [saving, setSaving] = useState(false);
  const [errors, setErrors] = useState({});
  // Once the user edits these by hand, stop overwriting them with suggestions.
  const touched = useRef({ next_due_date: editing, dose_number: editing });
  const inFlight = useRef(false);
  const mounted = useMountedRef();
  const scrollRef = useRef(null);
  // Unsaved-work guard: start values, fields the user changed (suggestions
  // that fill a field on their own do not count) and the latest state.
  const startForm = useRef(form);
  const userKeys = useRef(new Set());
  const allowLeave = useRef(false);
  const latest = useRef({ form, certificate, removeCert });
  latest.current = { form, certificate, removeCert };

  const isDirty = useCallback(() => {
    const { form: f, certificate: cert, removeCert: rm } = latest.current;
    if (cert || rm) return true;
    return [...userKeys.current].some((k) => String(f[k] ?? '').trim() !== String(startForm.current[k] ?? '').trim());
  }, []);

  useEffect(() => navigation.addListener('beforeRemove', (e) => {
    if (allowLeave.current || !isDirty()) return;
    e.preventDefault();
    Alert.alert(editing ? 'Discard your changes?' : 'Discard this record?', undefined, [
      { text: 'Keep editing', style: 'cancel' },
      { text: 'Discard', style: 'destructive', onPress: () => navigation.dispatch(e.data.action) },
    ]);
  }), [navigation, isDirty, editing]);

  const set = (key) => (value) => {
    userKeys.current.add(key);
    if (key in touched.current) touched.current[key] = true;
    setForm((f) => ({ ...f, [key]: value }));
    setErrors((e) => ({ ...e, [key]: undefined }));
  };

  // Vaccine name suggestions from the pet's standard schedule.
  useEffect(() => {
    if (!petId) return undefined;
    let active = true;
    vaccinationApi.getSchedule(petId)
      .then((res) => {
        if (!active) return;
        const items = (res.data.items || []).filter((i) => !String(i.vaccine_key).startsWith('other:'));
        // Unique names only (they are used as list keys).
        const seen = new Set();
        setNames(items
          .filter((i) => i.vaccine_name && !seen.has(i.vaccine_name) && seen.add(i.vaccine_name))
          .map((i) => ({ name: i.vaccine_name, core: i.core })));
      })
      .catch(() => {});
    return () => { active = false; };
  }, [petId]);

  // Suggested next due date / dose number from the schedule (debounced).
  useEffect(() => {
    const name = form.vaccine_name.trim();
    if (!petId || !name || !isIsoDate(form.administered_date)) {
      setSuggestion(null);
      return undefined;
    }
    let active = true;
    const timer = setTimeout(() => {
      vaccinationApi.suggest(petId, {
        vaccine_name: name,
        administered_date: form.administered_date,
        ...(editing ? { exclude_id: record.id } : {}),
      })
        .then((res) => {
          if (!active) return;
          const s = res.data;
          setSuggestion(s?.next_due_date ? s : null);
          if (s?.next_due_date && !touched.current.next_due_date) {
            setForm((f) => ({ ...f, next_due_date: s.next_due_date }));
          }
          if (s?.dose_number && !touched.current.dose_number) {
            setForm((f) => ({ ...f, dose_number: String(s.dose_number) }));
          }
        })
        .catch(() => { if (active) setSuggestion(null); });
    }, 400);
    return () => { active = false; clearTimeout(timer); };
  }, [petId, form.vaccine_name, form.administered_date]);

  const acceptAsset = (asset) => {
    if (!asset) return;
    const size = asset.fileSize || asset.size;
    if (size && size > MAX_FILE_BYTES) return Alert.alert('File too large', 'Please choose an image smaller than 20 MB.');
    const type = asset.mimeType && asset.mimeType.startsWith('image/') ? asset.mimeType : 'image/jpeg';
    const ext = type.split('/')[1] === 'png' ? 'png' : type.split('/')[1] === 'webp' ? 'webp' : 'jpg';
    setCertificate({ uri: asset.uri, type, name: asset.fileName || `certificate.${ext}` });
    setRemoveCert(false);
  };

  const takePhoto = async () => {
    try {
      const perm = await ImagePicker.requestCameraPermissionsAsync();
      if (!perm.granted) return Alert.alert('Permission needed', 'Camera access is required to photograph the certificate.');
      const res = await ImagePicker.launchCameraAsync(imageOptions);
      if (!res.canceled) acceptAsset(res.assets?.[0]);
    } catch (e) {
      Alert.alert('Camera unavailable', e.message || 'Could not open the camera.');
    }
  };

  const pickImage = async () => {
    try {
      const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!perm.granted) return Alert.alert('Permission needed', 'Photo library access is required to choose the certificate.');
      const res = await ImagePicker.launchImageLibraryAsync(imageOptions);
      if (!res.canceled) acceptAsset(res.assets?.[0]);
    } catch (e) {
      Alert.alert('Gallery unavailable', e.message || 'Could not open the photo library.');
    }
  };

  const validate = () => {
    const e = {};
    const today = todayYmd();
    if (!form.vaccine_name.trim()) e.vaccine_name = 'Vaccine name is required';
    if (!isIsoDate(form.administered_date)) e.administered_date = 'Use YYYY-MM-DD, e.g. 2026-03-20';
    else if (form.administered_date > today) e.administered_date = 'Cannot be in the future';
    if (form.next_due_date) {
      if (!isIsoDate(form.next_due_date)) e.next_due_date = 'Use YYYY-MM-DD, e.g. 2027-03-20';
      else if (isIsoDate(form.administered_date) && form.next_due_date <= form.administered_date) {
        e.next_due_date = 'Must be after the date given';
      }
    }
    if (form.dose_number) {
      const n = Number(form.dose_number);
      if (!Number.isInteger(n) || n < 1 || n > 10) e.dose_number = 'Whole number from 1 to 10';
    }
    setErrors(e);
    const ok = Object.keys(e).length === 0;
    // Most fields sit near the top: bring the first error into view.
    if (!ok) scrollRef.current?.scrollTo?.({ y: 0, animated: true });
    return ok;
  };

  const submit = async () => {
    if (inFlight.current) return undefined; // double-tap guard
    if (!petId) return Alert.alert('No pet selected', 'Go back and choose a pet first.');
    if (!validate()) return undefined;
    inFlight.current = true;
    setSaving(true);
    try {
      const fd = new FormData();
      if (!editing) fd.append('pet_id', petId);
      Object.entries(form).forEach(([k, v]) => fd.append(k, String(v ?? '').trim()));
      if (certificate) fd.append('certificate', certificate);
      else if (removeCert) fd.append('remove_certificate', 'true');

      const res = editing ? await vaccinationApi.update(record.id, fd) : await vaccinationApi.add(fd);
      // Saved - cache / reminder refresh is best-effort and must not report a failed save.
      await invalidateVaccinationQueries().catch(() => {});
      refreshVaccineReminders(user?.id);

      const saved = res.data.vaccination;
      const vaccine = saved?.vaccine_name || form.vaccine_name.trim();
      allowLeave.current = true; // saved: leaving is fine now
      if (editing) {
        toast.success(`${possessive(petName)} ${vaccine} record updated`);
        // The record page reloads on focus.
        if (mounted.current) navigation.goBack();
      } else {
        const nextDue = saved?.next_due_date ? `. Next dose ${formatYmd(saved.next_due_date)}.` : '';
        toast.success(`${vaccine} saved to ${possessive(petName)} vaccinations${nextDue}`, {
          duration: nextDue ? 4000 : 2600,
        });
        // Back to the vaccinations page, on this vaccine's card.
        if (mounted.current) {
          navigation.popTo('Vaccination', { focusPetId: petId, focusVaccine: vaccine }, { merge: true });
        }
      }
    } catch (err) {
      const msg = friendlySaveError(errorMessage(err));
      if (/date given/i.test(msg)) {
        setErrors((x) => ({ ...x, administered_date: msg }));
        scrollRef.current?.scrollTo?.({ y: 0, animated: true });
      }
      Alert.alert('Could not save', msg);
    } finally {
      inFlight.current = false;
      if (mounted.current) setSaving(false);
    }
    return undefined;
  };

  const existingCert = editing && record.certificate_url && !removeCert && !certificate ? record.certificate_url : null;
  const previewUri = certificate?.uri || existingCert;
  const nameKey = form.vaccine_name.trim().toLowerCase();

  return (
    <KeyboardAvoidingView style={[styles.flex, { backgroundColor: theme.background }]} behavior={KEYBOARD_BEHAVIOR}>
      <Screen
        keyboard={false}
        scrollRef={scrollRef}
        footer={(
          <Button
            title={editing ? 'Save changes' : 'Save'}
            icon="checkmark-circle"
            onPress={submit}
            loading={saving}
            size="lg"
            fullWidth
          />
        )}
      >
        <ScreenHeader
          title={editing ? `Edit ${possessive(petName)} ${record.vaccine_name} record` : `Record a dose for ${petLabel}`}
          subtitle="From the vet or the vaccination card"
        />

        {/* Vaccine */}
        <Card index={0}>
          <FormSection icon="medkit" tone="butter" title="Vaccine" hint="Pick from the schedule or type your own" />
          <Input
            label="Vaccine name *"
            placeholder="e.g. Rabies, DHPP"
            leftIcon="medkit-outline"
            value={form.vaccine_name}
            onChangeText={set('vaccine_name')}
            autoCapitalize="words"
            error={errors.vaccine_name}
          />
          {names.length > 0 && (
            <View style={[styles.chips, { marginTop: -4 }]}>
              {names.map((n) => (
                <Chip
                  key={n.name}
                  size="sm"
                  label={`${n.name}${n.core ? '' : ' (optional)'}`}
                  selected={nameKey === n.name.toLowerCase()}
                  onPress={() => set('vaccine_name')(n.name)}
                />
              ))}
            </View>
          )}
          <Input
            label="Dose number"
            placeholder="e.g. 1"
            leftIcon="layers-outline"
            value={form.dose_number}
            onChangeText={set('dose_number')}
            keyboardType="number-pad"
            error={errors.dose_number}
            style={{ marginBottom: 0 }}
          />
        </Card>

        {/* Dates */}
        <Card index={1}>
          <FormSection icon="calendar" tone="sky" title="Dates" hint="We'll suggest the next due date for you" />
          <Input
            label="Date given * (YYYY-MM-DD)"
            placeholder={todayYmd()}
            leftIcon="calendar-outline"
            value={form.administered_date}
            onChangeText={set('administered_date')}
            error={errors.administered_date}
          />
          <View style={[styles.chips, { marginTop: -4 }]}>
            <Chip size="sm" label="Today" selected={form.administered_date === todayYmd()} onPress={() => set('administered_date')(todayYmd())} />
            <Chip size="sm" label="Yesterday" selected={form.administered_date === todayYmd(-1)} onPress={() => set('administered_date')(todayYmd(-1))} />
            <Chip size="sm" label="1 week ago" selected={form.administered_date === todayYmd(-7)} onPress={() => set('administered_date')(todayYmd(-7))} />
          </View>

          <Input
            label="Next due date (YYYY-MM-DD)"
            placeholder="Leave blank to use the schedule"
            leftIcon="alarm-outline"
            value={form.next_due_date}
            onChangeText={set('next_due_date')}
            error={errors.next_due_date}
          />
          {suggestion ? (
            <SuggestionBanner
              suggestion={suggestion}
              applied={form.next_due_date === suggestion.next_due_date}
              onPress={() => set('next_due_date')(suggestion.next_due_date)}
            />
          ) : null}
          {isIsoDate(form.administered_date) && (
            <View style={[styles.chips, { marginBottom: 0 }]}>
              <Chip size="sm" label="+1 month" onPress={() => set('next_due_date')(shiftYmd(form.administered_date, { months: 1 }))} />
              <Chip size="sm" label="+1 year" onPress={() => set('next_due_date')(shiftYmd(form.administered_date, { years: 1 }))} />
              <Chip size="sm" label="+3 years" onPress={() => set('next_due_date')(shiftYmd(form.administered_date, { years: 3 }))} />
              {form.next_due_date ? (
                <Chip size="sm" icon="close" label="Clear" onPress={() => set('next_due_date')('')} />
              ) : null}
            </View>
          )}
        </Card>

        {/* Details */}
        <Card index={2}>
          <FormSection icon="clipboard" tone="mint" title="Details" hint="Optional, but handy for your vet" />
          <Input label="Batch / lot number" placeholder="From the vaccine sticker" leftIcon="barcode-outline" value={form.batch_number} onChangeText={set('batch_number')} autoCapitalize="characters" />
          <Input label="Clinic / hospital" placeholder={clinicPlaceholder(country)} leftIcon="business-outline" value={form.clinic_name} onChangeText={set('clinic_name')} autoCapitalize="words" />
          <Input
            label="Vet name & notes"
            placeholder="e.g. Dr. Ahmed, mild swelling, resolved"
            leftIcon="document-text-outline"
            value={form.notes}
            onChangeText={set('notes')}
            multiline
            numberOfLines={3}
            autoCapitalize="sentences"
            style={{ marginBottom: 0 }}
          />
        </Card>

        {/* Certificate */}
        <Card index={3}>
          <FormSection icon="document-attach" tone="lavender" title="Certificate" hint="Certificate / vaccination card photo (optional)" />
          {previewUri ? (
            <Animated.View key={previewUri} entering={fadeIn(0, 200)} style={styles.previewWrap}>
              <Image
                source={{ uri: previewUri }}
                style={[styles.preview, { borderRadius: radius.md, backgroundColor: theme.surfaceAlt }]}
                resizeMode="cover"
              />
              <AnimatedPressable
                onPress={() => { if (certificate) setCertificate(null); else setRemoveCert(true); }}
                accessibilityRole="button"
                accessibilityLabel="Remove photo"
                hitSlop={6}
                style={[styles.removePill, { backgroundColor: theme.surface, borderColor: theme.border }, shadow.sm]}
              >
                <Ionicons name="close" size={15} color={theme.error} />
                <Text style={[type.caption, { color: theme.error }]}>Remove photo{' '}</Text>
              </AnimatedPressable>
              {certificate ? (
                <View style={[styles.newPill, { backgroundColor: theme.primary }]}>
                  <Ionicons name="sparkles" size={12} color={theme.onPrimary} />
                  <Text style={[type.caption, { color: theme.onPrimary }]}>New{' '}</Text>
                </View>
              ) : null}
            </Animated.View>
          ) : (
            <Animated.View
              entering={FadeIn.duration(220)}
              style={[styles.dropZone, { borderColor: theme.borderStrong, backgroundColor: theme.surfaceAlt, borderRadius: radius.md }]}
            >
              <View style={[styles.dropIcon, { backgroundColor: theme.pastel.lavender.bg }]}>
                <Ionicons name="image-outline" size={24} color={theme.pastel.lavender.fg} />
              </View>
              <Text style={[type.smallStrong, { color: theme.text, textAlign: 'center' }]}>Snap the vaccination card{' '}</Text>
              <Text style={[type.caption, { color: theme.textMuted, textAlign: 'center', marginTop: 2 }]}>
                Keep a copy safe for vet visits and travel{' '}
              </Text>
            </Animated.View>
          )}
          <View style={styles.photoRow}>
            <Button title="Camera" icon="camera-outline" variant="secondary" onPress={takePhoto} style={styles.flex} />
            <Button title="Gallery" icon="images-outline" variant="secondary" onPress={pickImage} style={styles.flex} />
          </View>
          {removeCert && !certificate ? (
            <FadeInView from="fade">
              <View style={[styles.removeNote, { backgroundColor: theme.warningSoft, borderRadius: radius.sm }]}>
                <Ionicons name="information-circle-outline" size={15} color={theme.warning} />
                <Text style={[type.caption, styles.flex, { color: theme.text }]}>The current photo will be removed when you save.</Text>
              </View>
            </FadeInView>
          ) : null}
        </Card>

      </Screen>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  sectionHead: { flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 14 },
  sectionIcon: { width: 32, height: 32, alignItems: 'center', justifyContent: 'center' },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 14 },
  suggestBox: { flexDirection: 'row', alignItems: 'center', gap: 10, padding: 12, borderWidth: 1, marginTop: -4, marginBottom: 12 },
  previewWrap: { marginBottom: 12 },
  preview: { width: '100%', height: 190 },
  removePill: {
    position: 'absolute', top: 10, right: 10, flexDirection: 'row', alignItems: 'center', gap: 4,
    paddingVertical: 6, paddingHorizontal: 10, borderRadius: 999, borderWidth: 1,
  },
  newPill: {
    position: 'absolute', top: 10, left: 10, flexDirection: 'row', alignItems: 'center', gap: 4,
    paddingVertical: 4, paddingHorizontal: 9, borderRadius: 999,
  },
  dropZone: { alignItems: 'center', paddingVertical: 20, paddingHorizontal: 16, borderWidth: 1.5, borderStyle: 'dashed', marginBottom: 12 },
  dropIcon: { width: 48, height: 48, borderRadius: 24, alignItems: 'center', justifyContent: 'center', marginBottom: 8 },
  photoRow: { flexDirection: 'row', gap: 10 },
  removeNote: { flexDirection: 'row', alignItems: 'center', gap: 6, padding: 10, marginTop: 10 },
});
