import React, { useCallback, useEffect, useRef, useState } from 'react';
import { View, Text, StyleSheet, Alert, Image, Share, KeyboardAvoidingView } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { Ionicons } from '@expo/vector-icons';
import Animated, { FadeIn, ZoomIn } from 'react-native-reanimated';
import * as ImagePicker from 'expo-image-picker';
import { useTheme } from '../context/ThemeContext';
import { reportApi } from '../api/index';
import {
  Screen, ScreenHeader, SectionTitle, Button, Card, Input, Badge, Chip, EmptyState, ErrorState,
  Mascot, PawIcon, PawLoader, SkeletonList, SuccessBurst, FadeInView,
} from '../ui';
import {
  SPECIES_OPTIONS, URGENCY_OPTIONS, getDeviceLocation, reverseGeocode, showPermissionAlert, timeAgo,
} from '../utils/streetReports';
import { KEYBOARD_BEHAVIOR, errorMessage, useMountedRef } from '../utils/screenHelpers';

const EMPTY_FORM = { species: '', otherSpecies: '', urgency: 'medium', animal_condition: '', description: '', address: '' };

// Urgency → pastel used for the chip and a short explanation under the chips.
const URGENCY_TONE = { low: 'mint', medium: 'butter', high: 'peach', critical: 'rose' };
const URGENCY_HINT = {
  low: 'The animal seems okay but could use some help.',
  medium: 'Needs attention soon — e.g. hungry, weak or lost.',
  high: 'Injured or in distress and needs help today.',
  critical: 'Life-threatening — needs help right now.',
};

// Card for one step of the report form: icon bubble, title and a check that
// pops in once the step has what it needs.
function FormSection({ step, icon, title, tone = 'mint', done, right, children, index }) {
  const { theme, type, radius } = useTheme();
  const p = theme.pastel[tone] || theme.pastel.mint;
  return (
    <Card index={index}>
      <View style={styles.sectionHead}>
        <View style={[styles.sectionIcon, { backgroundColor: p.bg, borderRadius: radius.md }]}>
          <Ionicons name={icon} size={20} color={p.fg} />
        </View>
        <View style={styles.flex}>
          <Text style={[type.caption, { color: theme.textMuted }]}>Step {step}</Text>
          <Text style={[type.title, { color: theme.text }]} accessibilityRole="header">{title}</Text>
        </View>
        {right}
        {done ? (
          <Animated.View entering={ZoomIn.springify().damping(12)} style={[styles.doneDot, { backgroundColor: theme.primary }]}>
            <Ionicons name="checkmark" size={14} color={theme.onPrimary} />
          </Animated.View>
        ) : null}
      </View>
      {children}
    </Card>
  );
}

function MetaLine({ icon, children }) {
  const { theme, type } = useTheme();
  return (
    <View style={styles.metaLine}>
      <Ionicons name={icon} size={13} color={theme.textMuted} />
      <Text style={[type.caption, styles.flex, { color: theme.textSecondary }]} numberOfLines={1}>{children}</Text>
    </View>
  );
}

export default function StreetAnimalReportingScreen({ navigation }) {
  const { theme, type, radius, space } = useTheme();
  const [mode, setMode] = useState('list'); // 'list' | 'form' | 'success'
  const [reports, setReports] = useState([]);
  const [fetching, setFetching] = useState(true);
  const [listError, setListError] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [trackId, setTrackId] = useState('');
  const [tracking, setTracking] = useState(false);

  const [form, setForm] = useState(EMPTY_FORM);
  const [image, setImage] = useState(null); // { uri, mimeType, fileName }
  const [loc, setLoc] = useState(null); // { latitude, longitude, accuracy, approximate }
  const [locStatus, setLocStatus] = useState('idle'); // idle | locating | ok | error
  const [locError, setLocError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [created, setCreated] = useState(null);
  const [burst, setBurst] = useState(0);
  const locRequest = useRef(0);
  const submitting$ = useRef(false);
  const mounted = useMountedRef();

  const set = (k) => (v) => setForm((f) => ({ ...f, [k]: v }));

  const loadReports = useCallback(async () => {
    try {
      const res = await reportApi.getAll({ mine: 1, sort: 'newest', limit: 50 });
      if (!mounted.current) return;
      setReports(res.data.reports || []);
      setListError('');
    } catch (e) {
      // keep the previous list; show the error with a retry
      if (mounted.current) setListError(errorMessage(e, 'Could not load your reports.'));
    } finally {
      if (mounted.current) setFetching(false);
    }
  }, [mounted]);

  useFocusEffect(useCallback(() => { loadReports(); }, [loadReports]));

  const onRefresh = async () => { setRefreshing(true); await loadReports(); if (mounted.current) setRefreshing(false); };
  const retryList = () => { setFetching(true); loadReports(); };

  // Entrance once: the list view unmounts while the form or success view is
  // open, so only its first appearance plays the card stagger. The flag stays
  // fixed while a view is shown, because toggling Card's `animated` on a
  // mounted Card swaps its wrapper and would remount it.
  const listAnim = useRef({ mode, animate: true });
  if (listAnim.current.mode !== mode) listAnim.current = { mode, animate: false };
  const animateList = listAnim.current.animate;

  // ── Automatic geo-tagging ────────────────────────────────────────────────
  const captureLocation = useCallback(async () => {
    const reqId = ++locRequest.current;
    setLocStatus('locating');
    setLocError('');
    try {
      const { coords, approximate } = await getDeviceLocation();
      if (!mounted.current || reqId !== locRequest.current) return;
      const next = { latitude: coords.latitude, longitude: coords.longitude, accuracy: coords.accuracy, approximate };
      setLoc(next);
      setLocStatus('ok');
      const address = await reverseGeocode(coords.latitude, coords.longitude);
      // Don't overwrite an address the user has already typed.
      if (mounted.current && reqId === locRequest.current && address) setForm((f) => (f.address.trim() ? f : { ...f, address }));
    } catch (err) {
      if (!mounted.current || reqId !== locRequest.current) return;
      setLocStatus('error');
      setLocError(err.message);
      if (err.code === 'denied' && err.canAskAgain === false) {
        showPermissionAlert('Location permission needed', 'Enable location access in Settings so rescuers can find the animal, or type the address manually.');
      }
    }
  }, [mounted]);

  useEffect(() => {
    if (mode === 'form' && locStatus === 'idle') captureLocation();
  }, [mode, locStatus, captureLocation]);

  // Celebrate the new Report ID once the success view is on screen.
  useEffect(() => {
    if (mode !== 'success') return undefined;
    const t = setTimeout(() => setBurst((n) => n + 1), 250);
    return () => clearTimeout(t);
  }, [mode]);

  // ── Photo ────────────────────────────────────────────────────────────────
  const pickImage = async (source) => {
    try {
      const perm = source === 'camera'
        ? await ImagePicker.requestCameraPermissionsAsync()
        : await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!perm.granted) {
        if (perm.canAskAgain === false) {
          showPermissionAlert(
            source === 'camera' ? 'Camera permission needed' : 'Photo library permission needed',
            'Please allow access in Settings to attach a photo of the animal.',
          );
        } else {
          Alert.alert('Permission denied', 'A photo helps rescuers identify the animal.');
        }
        return;
      }
      const opts = { mediaTypes: ['images'], quality: 0.7, allowsEditing: false };
      const res = source === 'camera'
        ? await ImagePicker.launchCameraAsync(opts)
        : await ImagePicker.launchImageLibraryAsync(opts);
      if (!res.canceled && res.assets?.[0]) {
        const a = res.assets[0];
        setImage({ uri: a.uri, mimeType: a.mimeType || 'image/jpeg', fileName: a.fileName || `report-${Date.now()}.jpg` });
      }
    } catch (err) {
      Alert.alert('Could not open ' + (source === 'camera' ? 'camera' : 'gallery'), err.message);
    }
  };

  // ── Submit ───────────────────────────────────────────────────────────────
  const doSubmit = async () => {
    if (submitting$.current) return; // double-tap guard
    submitting$.current = true;
    const species = form.species === 'Other' ? form.otherSpecies.trim() || 'Other' : form.species;
    setSubmitting(true);
    try {
      const fd = new FormData();
      if (image) fd.append('image', { uri: image.uri, type: image.mimeType, name: image.fileName });
      const fields = {
        species,
        urgency: form.urgency,
        animal_condition: form.animal_condition.trim(),
        description: form.description.trim(),
        address: form.address.trim(),
        latitude: loc?.latitude,
        longitude: loc?.longitude,
      };
      Object.entries(fields).forEach(([k, v]) => {
        if (v !== undefined && v !== null && v !== '') fd.append(k, String(v));
      });
      const res = await reportApi.create(fd);
      if (!mounted.current) return;
      setCreated(res.data.report);
      setMode('success');
      loadReports();
    } catch (err) {
      Alert.alert('Could not submit report', errorMessage(err));
    } finally {
      submitting$.current = false;
      if (mounted.current) setSubmitting(false);
    }
  };

  const submit = () => {
    if (submitting$.current) return;
    if (!form.species) return Alert.alert('Species', 'Please choose the type of animal.');
    if (!image && !form.description.trim()) {
      return Alert.alert('Add details', 'Please attach a photo or describe the animal.');
    }
    if (!loc && !form.address.trim()) {
      return Alert.alert('Location needed', 'Tap "Refresh location" or type the address where the animal is.');
    }
    if (!image) {
      return Alert.alert('No photo', 'A photo greatly helps rescuers find and assess the animal. Submit without one?', [
        { text: 'Add photo', style: 'cancel' },
        { text: 'Submit anyway', onPress: doSubmit },
      ]);
    }
    doSubmit();
  };

  const resetForm = () => {
    locRequest.current += 1;
    setForm(EMPTY_FORM);
    setImage(null);
    setLoc(null);
    setLocStatus('idle');
    setLocError('');
  };

  const shareReport = (r) => Share.share({
    message: `I reported a street animal on the Integrated Animal Welfare and Rescue System.\nReport ID: ${r.report_number}\nUse this ID in the app to track the rescue status.`,
  }).catch(() => {});

  const track = async () => {
    if (tracking) return;
    const id = trackId.trim().toUpperCase();
    if (!/^RPT-[A-Z0-9]{4,20}$/.test(id)) return Alert.alert('Invalid Report ID', 'Report IDs look like RPT-1A2B3C4D.');
    setTracking(true);
    try {
      const res = await reportApi.track(id);
      if (!mounted.current) return;
      setTrackId('');
      navigation.navigate('ReportDetail', { id: res.data.report.id, report: res.data.report });
    } catch (err) {
      if (err.status === 404) Alert.alert('Not found', 'No report with that ID was found in your reports.');
      else Alert.alert('Could not track report', errorMessage(err));
    } finally {
      if (mounted.current) setTracking(false);
    }
  };

  const openDetail = (r) => navigation.navigate('ReportDetail', { id: r.id });

  // ── Success view ─────────────────────────────────────────────────────────
  if (mode === 'success' && created) {
    return (
      <Screen pattern contentContainerStyle={styles.successContent}>
        <View style={styles.successWrap}>
          <View style={styles.burstWrap} collapsable={false}>
            <Animated.View
              entering={ZoomIn.springify().damping(12)}
              style={[styles.successBlob, { backgroundColor: theme.successSoft }]}
            >
              <Mascot name="dog" size={104} />
            </Animated.View>
            <Animated.View
              entering={ZoomIn.delay(260).springify().damping(10)}
              style={[styles.successCheck, { backgroundColor: theme.primary, borderColor: theme.background }]}
            >
              <Ionicons name="checkmark" size={20} color={theme.onPrimary} />
            </Animated.View>
            <SuccessBurst play={burst} size={200} />
          </View>

          <FadeInView delay={120}>
            <Text style={[type.h2, styles.center, { color: theme.text }]} accessibilityRole="header">Report Submitted</Text>
            <Text style={[type.body, styles.center, { color: theme.textSecondary, marginTop: space.xs }]}>
              Thank you! Nearby rescuers have been notified. Save your Report ID to track the rescue.
            </Text>
          </FadeInView>

          <FadeInView delay={220} style={styles.fullWidth}>
            <View
              style={[
                styles.idCard,
                { borderColor: theme.primary, backgroundColor: theme.primaryLight, borderRadius: radius.lg },
              ]}
            >
              <Text style={[type.overline, styles.center, { color: theme.textSecondary }]}>Your unique Report ID</Text>
              <Animated.Text
                entering={ZoomIn.delay(380).springify().damping(13)}
                style={[type.display, styles.idText, { color: theme.primary }]}
                numberOfLines={1}
                adjustsFontSizeToFit
                selectable
              >
                {created.report_number}
              </Animated.Text>
              <View style={styles.idHintRow}>
                <Ionicons name="finger-print-outline" size={13} color={theme.textMuted} />
                <Text style={[type.caption, { color: theme.textMuted }]}>Long-press to copy</Text>
              </View>
            </View>
          </FadeInView>

          <FadeInView delay={320} style={[styles.fullWidth, styles.successActions]}>
            <Button title="Share / Copy Report ID" icon="share-social" onPress={() => shareReport(created)} fullWidth />
            <Button title="Track This Report" icon="search" variant="secondary" onPress={() => openDetail(created)} fullWidth />
            <Button title="Done" variant="ghost" onPress={() => { resetForm(); setCreated(null); setMode('list'); }} fullWidth />
          </FadeInView>
        </View>
      </Screen>
    );
  }

  // ── Form view ────────────────────────────────────────────────────────────
  if (mode === 'form') {
    const urgencyTone = theme.pastel[URGENCY_TONE[form.urgency]] || theme.pastel.butter;
    return (
      <KeyboardAvoidingView style={[styles.flex, { backgroundColor: theme.background }]} behavior={KEYBOARD_BEHAVIOR}>
        <Screen keyboard={false}>
          <ScreenHeader
            title="Report an Animal"
            emoji="🚨"
            tone="rose"
            subtitle="Your photo and location help rescuers reach the animal fast."
            onBack={() => { if (submitting) return; resetForm(); setMode('list'); }}
            backLabel="Cancel"
          />

          <FormSection index={0} step={1} icon="camera" title="Photo" tone="peach" done={!!image}>
            {image ? (
              <Animated.View key={image.uri} entering={FadeIn.duration(320)}>
                <Image
                  source={{ uri: image.uri }}
                  style={[styles.preview, { borderRadius: radius.md, backgroundColor: theme.skeleton }]}
                  accessibilityLabel="Selected photo of the animal"
                />
                <View style={styles.row2}>
                  <Button title="Retake" icon="camera-reverse-outline" size="sm" variant="secondary" onPress={() => pickImage('camera')} style={styles.flex} />
                  <Button title="Remove" icon="trash-outline" size="sm" variant="secondary" onPress={() => setImage(null)} style={styles.flex} />
                </View>
              </Animated.View>
            ) : (
              <View>
                <View style={[styles.dropZone, { borderColor: theme.borderStrong, backgroundColor: theme.surfaceAlt, borderRadius: radius.md }]}>
                  <View style={[styles.dropIcon, { backgroundColor: theme.pastel.peach.bg }]}>
                    <Ionicons name="image-outline" size={26} color={theme.pastel.peach.fg} />
                  </View>
                  <Text style={[type.small, styles.center, { color: theme.textSecondary }]}>
                    A clear photo helps rescuers spot and assess the animal.
                  </Text>
                </View>
                <View style={styles.row2}>
                  <Button title="Camera" icon="camera" onPress={() => pickImage('camera')} style={styles.flex} />
                  <Button title="Gallery" icon="images-outline" variant="secondary" onPress={() => pickImage('gallery')} style={styles.flex} />
                </View>
              </View>
            )}
          </FormSection>

          <FormSection
            index={1}
            step={2}
            icon="location"
            title="Location"
            tone="sky"
            done={!!loc || !!form.address.trim()}
          >
            <View style={[styles.mapTile, { backgroundColor: theme.pastel.sky.bg, borderColor: theme.pastel.sky.border, borderRadius: radius.md }]}>
              {locStatus === 'locating' ? (
                <PawLoader size="sm" color={theme.pastel.sky.fg} label="Getting your location…" />
              ) : loc ? (
                <Animated.View entering={FadeIn.duration(260)} style={styles.locRow}>
                  <View style={[styles.pin, { backgroundColor: theme.surface }]}>
                    <Ionicons name="navigate" size={20} color={theme.pastel.sky.fg} />
                  </View>
                  <View style={styles.flex}>
                    <Text style={[type.bodyStrong, styles.coordText, { color: theme.text }]}>
                      {loc.latitude.toFixed(6)}, {loc.longitude.toFixed(6)}
                    </Text>
                    <Text style={[type.caption, { color: theme.textSecondary }]}>
                      {loc.accuracy != null ? `Accuracy ±${Math.round(loc.accuracy)} m` : 'Accuracy unknown'}
                      {loc.approximate ? ' · last known position' : ''}
                    </Text>
                  </View>
                </Animated.View>
              ) : (
                <View style={styles.locRow}>
                  <View style={[styles.pin, { backgroundColor: theme.surface }]}>
                    <Ionicons name="location-outline" size={20} color={theme.textMuted} />
                  </View>
                  <Text style={[type.small, styles.flex, { color: theme.textSecondary }]}>No GPS fix yet.</Text>
                </View>
              )}
            </View>
            <Button
              title="Refresh location"
              icon="refresh"
              variant="soft"
              size="sm"
              onPress={captureLocation}
              disabled={locStatus === 'locating'}
              style={styles.refreshBtn}
            />
            {locStatus === 'error' && (
              <ErrorState compact message={`${locError} You can type the address below.`} />
            )}
            <Input
              label="Address (edit if needed)"
              placeholder="Street, area, landmark"
              leftIcon="map-outline"
              value={form.address}
              onChangeText={set('address')}
              autoCapitalize="sentences"
              multiline
              numberOfLines={2}
              style={styles.lastInput}
            />
          </FormSection>

          <FormSection index={2} step={3} icon="paw" title="Animal" tone="mint" done={!!form.species}>
            <Text style={[type.smallStrong, styles.label, { color: theme.textSecondary }]}>Species</Text>
            <View style={styles.chips}>
              {SPECIES_OPTIONS.map((s) => (
                <Chip key={s.value} label={`${s.emoji} ${s.value}`} selected={form.species === s.value} onPress={() => set('species')(s.value)} />
              ))}
            </View>
            {form.species === 'Other' && (
              <Animated.View entering={FadeIn.duration(220)}>
                <Input placeholder="Which animal? e.g. Donkey, Goat" leftIcon="help-circle-outline" value={form.otherSpecies} onChangeText={set('otherSpecies')} autoCapitalize="words" />
              </Animated.View>
            )}
            <Text style={[type.smallStrong, styles.label, { color: theme.textSecondary }]}>Urgency</Text>
            <View style={styles.chips}>
              {URGENCY_OPTIONS.map((u) => (
                <Chip
                  key={u.value}
                  label={u.label}
                  tone={URGENCY_TONE[u.value]}
                  selected={form.urgency === u.value}
                  onPress={() => set('urgency')(u.value)}
                  accessibilityLabel={`${u.label} urgency`}
                />
              ))}
            </View>
            {!!URGENCY_HINT[form.urgency] && (
              <Animated.View
                key={form.urgency}
                entering={FadeIn.duration(220)}
                style={[styles.urgencyHint, { backgroundColor: urgencyTone.bg, borderRadius: radius.sm }]}
              >
                <Ionicons name={form.urgency === 'critical' || form.urgency === 'high' ? 'alert-circle' : 'information-circle'} size={16} color={urgencyTone.fg} />
                <Text style={[type.small, styles.flex, { color: urgencyTone.fg }]}>{URGENCY_HINT[form.urgency]}</Text>
              </Animated.View>
            )}
            <Input label="Condition" placeholder="e.g. Injured leg, bleeding, weak" leftIcon="bandage-outline" value={form.animal_condition} onChangeText={set('animal_condition')} autoCapitalize="sentences" />
            <Input label="Description" placeholder="What did you see? Any landmarks?" leftIcon="chatbubble-ellipses-outline" value={form.description} onChangeText={set('description')} autoCapitalize="sentences" multiline numberOfLines={3} style={styles.lastInput} />
          </FormSection>

          <Button title="Submit Report" icon="paper-plane" onPress={submit} loading={submitting} size="lg" fullWidth style={{ marginTop: space.md }} />
          <View style={styles.footNote}>
            <PawIcon size={14} color={theme.textMuted} heart />
            <Text style={[type.caption, { color: theme.textMuted }]}>Every report helps an animal get home safe.</Text>
          </View>
        </Screen>
      </KeyboardAvoidingView>
    );
  }

  // ── List view ────────────────────────────────────────────────────────────
  return (
    <Screen refreshing={refreshing} onRefresh={onRefresh} pattern>
      <ScreenHeader
        title="Street Animal Reports"
        emoji="📍"
        tone="rose"
        subtitle="Report stray or injured animals and follow the rescue."
      />

      <Card tint="rose" index={0} animated={animateList} style={styles.heroCard}>
        <View style={styles.heroRow}>
          <View style={styles.flex}>
            <Text style={[type.title, { color: theme.pastel.rose.fg }]}>Spotted an animal in need?</Text>
            <Text style={[type.small, { color: theme.text, marginTop: space.xxs }]}>
              Snap a photo and share the spot — it only takes a minute.
            </Text>
          </View>
          <Mascot name="heart" size={64} animated={false} />
        </View>
        <Button title="Report an Animal" icon="megaphone" onPress={() => setMode('form')} size="lg" fullWidth style={{ marginTop: space.md }} />
      </Card>

      <Card index={1} animated={animateList}>
        <View style={styles.sectionHead}>
          <View style={[styles.sectionIcon, { backgroundColor: theme.pastel.sky.bg, borderRadius: radius.md }]}>
            <Ionicons name="search" size={18} color={theme.pastel.sky.fg} />
          </View>
          <View style={styles.flex}>
            <Text style={[type.title, { color: theme.text }]}>Track by Report ID</Text>
            <Text style={[type.caption, { color: theme.textSecondary }]}>Have an ID like RPT-1A2B3C4D? Check its status.</Text>
          </View>
        </View>
        <View style={styles.trackRow}>
          <Input
            placeholder="RPT-XXXXXXXX"
            leftIcon="pricetag-outline"
            value={trackId}
            onChangeText={setTrackId}
            autoCapitalize="characters"
            returnKeyType="search"
            onSubmitEditing={track}
            accessibilityLabel="Report ID"
            style={styles.trackInput}
          />
          <Button title="Track" onPress={track} loading={tracking} style={styles.trackBtn} />
        </View>
      </Card>

      <SectionTitle
        title="My Reports"
        icon="document-text-outline"
        subtitle={reports.length ? `${reports.length} report${reports.length === 1 ? '' : 's'}` : undefined}
      />
      {!!listError && !fetching && (
        <ErrorState compact message={listError} onRetry={retryList} />
      )}
      {fetching ? (
        <SkeletonList count={3} />
      ) : listError && reports.length === 0 ? null : reports.length === 0 ? (
        <EmptyState
          mascot="cat"
          compact
          title="You haven't reported any animals yet."
          message="When you spot a stray or injured animal, one quick report can bring help fast."
        />
      ) : (
        reports.map((r, i) => {
          const urg = r.urgency && theme.status[r.urgency];
          return (
            <Card
              key={r.id}
              index={i}
              animated={animateList}
              onPress={() => openDetail(r)}
              accessibilityLabel={`Open report ${r.report_number}`}
              padding={0}
            >
              <View style={styles.reportRow}>
                <View style={[styles.urgencyStripe, { backgroundColor: urg ? urg.fg : theme.border }]} />
                {r.image_url ? (
                  <Image source={{ uri: r.image_url }} style={[styles.thumb, { borderRadius: radius.sm, backgroundColor: theme.skeleton }]} />
                ) : (
                  <View style={[styles.thumb, styles.thumbEmpty, { backgroundColor: theme.surfaceAlt, borderRadius: radius.sm }]}>
                    <PawIcon size={24} color={theme.textMuted} />
                  </View>
                )}
                <View style={styles.reportBody}>
                  <Text style={[type.bodyStrong, styles.reportNumber, { color: theme.text }]}>{r.report_number}</Text>
                  <Text style={[type.small, { color: theme.textSecondary }]} numberOfLines={2}>
                    {[r.species, r.animal_condition || r.description].filter(Boolean).join(' — ')}
                  </Text>
                  {!!r.address && <MetaLine icon="location-outline">{r.address}</MetaLine>}
                  <MetaLine icon="time-outline">
                    {timeAgo(r.created_at)}{r.assignee?.name ? ` · ${r.assignee.name}` : ''}
                  </MetaLine>
                </View>
                <View style={styles.reportBadges}>
                  <Badge status={r.status} size="sm" style={styles.badgeEnd} />
                  {!!r.urgency && <Badge status={r.urgency} size="sm" style={styles.badgeEnd} />}
                </View>
              </View>
            </Card>
          );
        })
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  center: { textAlign: 'center' },
  fullWidth: { alignSelf: 'stretch' },
  sectionHead: { flexDirection: 'row', alignItems: 'center', gap: 12, marginBottom: 14 },
  sectionIcon: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center' },
  doneDot: { width: 24, height: 24, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  label: { marginBottom: 8 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 14 },
  row2: { flexDirection: 'row', gap: 10 },
  preview: { width: '100%', height: 210, marginBottom: 10 },
  dropZone: { alignItems: 'center', gap: 10, paddingVertical: 20, paddingHorizontal: 16, borderWidth: 1.5, borderStyle: 'dashed', marginBottom: 12 },
  dropIcon: { width: 52, height: 52, borderRadius: 26, alignItems: 'center', justifyContent: 'center' },
  mapTile: { borderWidth: 1, padding: 12, minHeight: 68, justifyContent: 'center' },
  locRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  pin: { width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center' },
  coordText: { fontVariant: ['tabular-nums'] },
  refreshBtn: { alignSelf: 'flex-start', marginTop: 10, marginBottom: 6 },
  lastInput: { marginTop: 8, marginBottom: 0 },
  urgencyHint: { flexDirection: 'row', alignItems: 'center', gap: 8, padding: 10, marginTop: -4, marginBottom: 14 },
  footNote: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, marginTop: 14 },
  heroCard: { marginBottom: 8 },
  heroRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  trackRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  trackInput: { flex: 1, marginBottom: 0 },
  trackBtn: { minHeight: 52 },
  metaLine: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 3 },
  reportRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 12, paddingLeft: 10, paddingRight: 12 },
  urgencyStripe: { width: 4, alignSelf: 'stretch', borderRadius: 2 },
  thumb: { width: 60, height: 60 },
  thumbEmpty: { alignItems: 'center', justifyContent: 'center' },
  reportBody: { flex: 1 },
  reportNumber: { fontVariant: ['tabular-nums'] },
  reportBadges: { alignItems: 'flex-end', gap: 6 },
  badgeEnd: { alignSelf: 'flex-end' },
  successContent: { justifyContent: 'center' },
  successWrap: { alignItems: 'center', paddingVertical: 24 },
  burstWrap: { width: 200, height: 180, alignItems: 'center', justifyContent: 'center', marginBottom: 8 },
  successBlob: { width: 148, height: 148, borderRadius: 74, alignItems: 'center', justifyContent: 'center' },
  successCheck: {
    position: 'absolute', right: 34, bottom: 22, width: 38, height: 38, borderRadius: 19,
    alignItems: 'center', justifyContent: 'center', borderWidth: 3,
  },
  idCard: { alignItems: 'stretch', borderWidth: 2, borderStyle: 'dashed', marginVertical: 20, paddingVertical: 22, paddingHorizontal: 16 },
  idText: { textAlign: 'center', marginTop: 8, letterSpacing: 1, fontVariant: ['tabular-nums'] },
  idHintRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 4, marginTop: 6 },
  successActions: { gap: 10 },
});
