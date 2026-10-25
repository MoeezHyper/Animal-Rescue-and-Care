import React, { useCallback, useEffect, useRef, useState } from 'react';
import { View, Text, StyleSheet, ScrollView, TouchableOpacity, Alert, ActivityIndicator, Image, Share, RefreshControl } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import * as ImagePicker from 'expo-image-picker';
import { useTheme } from '../context/ThemeContext';
import { reportApi } from '../api/index';
import { Card } from '../components/Card';
import { Button } from '../components/Button';
import { Input } from '../components/Input';
import { Badge } from '../components/Badge';
import {
  SPECIES_OPTIONS, URGENCY_OPTIONS, getDeviceLocation, reverseGeocode, showPermissionAlert, timeAgo,
} from '../utils/streetReports';

const EMPTY_FORM = { species: '', otherSpecies: '', urgency: 'medium', animal_condition: '', description: '', address: '' };

function Chip({ label, active, onPress, theme }) {
  return (
    <TouchableOpacity
      onPress={onPress}
      style={[styles.chip, {
        borderColor: active ? theme.primary : theme.border,
        backgroundColor: active ? theme.primaryLight : theme.surface,
      }]}
    >
      <Text style={[styles.chipText, { color: active ? theme.primary : theme.text }]}>{label}</Text>
    </TouchableOpacity>
  );
}

export default function StreetAnimalReportingScreen({ navigation }) {
  const { theme } = useTheme();
  const [mode, setMode] = useState('list'); // 'list' | 'form' | 'success'
  const [reports, setReports] = useState([]);
  const [fetching, setFetching] = useState(true);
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
  const locRequest = useRef(0);

  const set = (k) => (v) => setForm((f) => ({ ...f, [k]: v }));

  const loadReports = useCallback(async () => {
    try {
      const res = await reportApi.getAll({ mine: 1, sort: 'newest', limit: 50 });
      setReports(res.data.reports || []);
    } catch (e) {
      // keep previous list; pull-to-refresh retries
    } finally {
      setFetching(false);
    }
  }, []);

  useFocusEffect(useCallback(() => { loadReports(); }, [loadReports]));

  const onRefresh = async () => { setRefreshing(true); await loadReports(); setRefreshing(false); };

  // ── Automatic geo-tagging ────────────────────────────────────────────────
  const captureLocation = useCallback(async () => {
    const reqId = ++locRequest.current;
    setLocStatus('locating');
    setLocError('');
    try {
      const { coords, approximate } = await getDeviceLocation();
      if (reqId !== locRequest.current) return;
      const next = { latitude: coords.latitude, longitude: coords.longitude, accuracy: coords.accuracy, approximate };
      setLoc(next);
      setLocStatus('ok');
      const address = await reverseGeocode(coords.latitude, coords.longitude);
      if (reqId === locRequest.current && address) setForm((f) => ({ ...f, address }));
    } catch (err) {
      if (reqId !== locRequest.current) return;
      setLocStatus('error');
      setLocError(err.message);
      if (err.code === 'denied' && err.canAskAgain === false) {
        showPermissionAlert('Location permission needed', 'Enable location access in Settings so rescuers can find the animal, or type the address manually.');
      }
    }
  }, []);

  useEffect(() => {
    if (mode === 'form' && locStatus === 'idle') captureLocation();
  }, [mode, locStatus, captureLocation]);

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
      setCreated(res.data.report);
      setMode('success');
      loadReports();
    } catch (err) {
      Alert.alert('Could not submit report', err.message);
    } finally {
      setSubmitting(false);
    }
  };

  const submit = () => {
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
    message: `I reported a street animal on Animal Rescue & Care.\nReport ID: ${r.report_number}\nUse this ID in the app to track the rescue status.`,
  }).catch(() => {});

  const track = async () => {
    const id = trackId.trim().toUpperCase();
    if (!/^RPT-[A-Z0-9]{4,20}$/.test(id)) return Alert.alert('Invalid Report ID', 'Report IDs look like RPT-1A2B3C4D.');
    setTracking(true);
    try {
      const res = await reportApi.track(id);
      setTrackId('');
      navigation.navigate('ReportDetail', { id: res.data.report.id, report: res.data.report });
    } catch (err) {
      Alert.alert('Not found', err.status === 404 ? 'No report with that ID was found in your reports.' : err.message);
    } finally {
      setTracking(false);
    }
  };

  const openDetail = (r) => navigation.navigate('ReportDetail', { id: r.id });

  // ── Success view ─────────────────────────────────────────────────────────
  if (mode === 'success' && created) {
    return (
      <ScrollView style={{ flex: 1, backgroundColor: theme.background }} contentContainerStyle={styles.container}>
        <View style={styles.successWrap}>
          <Text style={styles.successEmoji}>✅</Text>
          <Text style={[styles.title, { color: theme.text, textAlign: 'center' }]}>Report Submitted</Text>
          <Text style={[styles.subtitle, { color: theme.textSecondary, textAlign: 'center' }]}>
            Thank you! Nearby rescuers have been notified. Save your Report ID to track the rescue.
          </Text>
          <Card style={[styles.idCard, { borderColor: theme.primary }]}>
            <Text style={[styles.idCaption, { color: theme.textSecondary }]}>YOUR UNIQUE REPORT ID</Text>
            <Text style={[styles.idText, { color: theme.primary }]} selectable>{created.report_number}</Text>
            <Text style={[styles.idHint, { color: theme.textSecondary }]}>Long-press to copy</Text>
          </Card>
          <Button title="📤 Share / Copy Report ID" onPress={() => shareReport(created)} style={styles.fullBtn} />
          <Button title="🔎 Track This Report" variant="secondary" onPress={() => openDetail(created)} style={styles.fullBtn} />
          <Button title="Done" variant="ghost" onPress={() => { resetForm(); setCreated(null); setMode('list'); }} style={styles.fullBtn} />
        </View>
      </ScrollView>
    );
  }

  // ── Form view ────────────────────────────────────────────────────────────
  if (mode === 'form') {
    return (
      <ScrollView style={{ flex: 1, backgroundColor: theme.background }} contentContainerStyle={styles.container} keyboardShouldPersistTaps="handled">
        <TouchableOpacity onPress={() => { resetForm(); setMode('list'); }} style={{ marginBottom: 12 }}>
          <Text style={{ color: theme.primary, fontWeight: '700', fontSize: 15 }}>← Cancel</Text>
        </TouchableOpacity>
        <Text style={[styles.title, { color: theme.text }]}>🚨 Report an Animal</Text>
        <Text style={[styles.subtitle, { color: theme.textSecondary }]}>Your photo and location help rescuers reach the animal fast.</Text>

        <Card>
          <Text style={[styles.formTitle, { color: theme.text }]}>📷 Photo</Text>
          {image ? (
            <View>
              <Image source={{ uri: image.uri }} style={styles.preview} />
              <View style={styles.row2}>
                <Button title="Retake" size="sm" variant="secondary" onPress={() => pickImage('camera')} style={{ flex: 1 }} />
                <Button title="Remove" size="sm" variant="secondary" onPress={() => setImage(null)} style={{ flex: 1 }} />
              </View>
            </View>
          ) : (
            <View style={styles.row2}>
              <Button title="📸 Camera" onPress={() => pickImage('camera')} style={{ flex: 1 }} />
              <Button title="🖼️ Gallery" variant="secondary" onPress={() => pickImage('gallery')} style={{ flex: 1 }} />
            </View>
          )}
        </Card>

        <Card>
          <View style={styles.locHeader}>
            <Text style={[styles.formTitle, { color: theme.text, marginBottom: 0 }]}>📍 Location</Text>
            <TouchableOpacity onPress={captureLocation} disabled={locStatus === 'locating'}>
              <Text style={{ color: theme.primary, fontWeight: '700', fontSize: 13 }}>🔄 Refresh location</Text>
            </TouchableOpacity>
          </View>
          {locStatus === 'locating' && (
            <View style={styles.locRow}>
              <ActivityIndicator color={theme.primary} size="small" />
              <Text style={[styles.locText, { color: theme.textSecondary }]}>Getting your location…</Text>
            </View>
          )}
          {loc && locStatus !== 'locating' && (
            <View style={[styles.coordBox, { backgroundColor: theme.primaryLight }]}>
              <Text style={[styles.coordText, { color: theme.text }]}>
                {loc.latitude.toFixed(6)}, {loc.longitude.toFixed(6)}
              </Text>
              <Text style={[styles.locText, { color: theme.textSecondary }]}>
                {loc.accuracy != null ? `Accuracy ±${Math.round(loc.accuracy)} m` : 'Accuracy unknown'}
                {loc.approximate ? ' · last known position' : ''}
              </Text>
            </View>
          )}
          {locStatus === 'error' && (
            <Text style={[styles.locText, { color: theme.error, marginVertical: 8 }]}>⚠️ {locError} You can type the address below.</Text>
          )}
          <Input label="Address (edit if needed)" placeholder="Street, area, landmark" value={form.address} onChangeText={set('address')} autoCapitalize="sentences" multiline numberOfLines={2} />
        </Card>

        <Card>
          <Text style={[styles.formTitle, { color: theme.text }]}>🐾 Animal</Text>
          <Text style={[styles.label, { color: theme.textSecondary }]}>Species</Text>
          <View style={styles.chips}>
            {SPECIES_OPTIONS.map((s) => (
              <Chip key={s.value} label={`${s.emoji} ${s.value}`} active={form.species === s.value} onPress={() => set('species')(s.value)} theme={theme} />
            ))}
          </View>
          {form.species === 'Other' && (
            <Input placeholder="Which animal? e.g. Donkey, Goat" value={form.otherSpecies} onChangeText={set('otherSpecies')} autoCapitalize="words" />
          )}
          <Text style={[styles.label, { color: theme.textSecondary }]}>Urgency</Text>
          <View style={styles.chips}>
            {URGENCY_OPTIONS.map((u) => (
              <Chip key={u.value} label={`${u.emoji} ${u.label}`} active={form.urgency === u.value} onPress={() => set('urgency')(u.value)} theme={theme} />
            ))}
          </View>
          <Input label="Condition" placeholder="e.g. Injured leg, bleeding, weak" value={form.animal_condition} onChangeText={set('animal_condition')} autoCapitalize="sentences" />
          <Input label="Description" placeholder="What did you see? Any landmarks?" value={form.description} onChangeText={set('description')} autoCapitalize="sentences" multiline numberOfLines={3} />
        </Card>

        <Button title="Submit Report" onPress={submit} loading={submitting} size="lg" />
      </ScrollView>
    );
  }

  // ── List view ────────────────────────────────────────────────────────────
  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: theme.background }}
      contentContainerStyle={styles.container}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
      keyboardShouldPersistTaps="handled"
    >
      <Text style={[styles.title, { color: theme.text }]}>📍 Street Animal Reports</Text>
      <Text style={[styles.subtitle, { color: theme.textSecondary }]}>Report stray or injured animals and follow the rescue.</Text>

      <Button title="🚨 Report an Animal" onPress={() => setMode('form')} size="lg" style={{ marginBottom: 16 }} />

      <Card>
        <Text style={[styles.formTitle, { color: theme.text }]}>🔎 Track by Report ID</Text>
        <View style={styles.trackRow}>
          <Input placeholder="RPT-XXXXXXXX" value={trackId} onChangeText={setTrackId} autoCapitalize="characters" style={{ flex: 1, marginBottom: 0 }} />
          <Button title="Track" onPress={track} loading={tracking} />
        </View>
      </Card>

      <Text style={[styles.sectionTitle, { color: theme.text }]}>📋 My Reports</Text>
      {fetching ? (
        <ActivityIndicator color={theme.primary} style={{ marginTop: 20 }} />
      ) : reports.length === 0 ? (
        <Card style={{ alignItems: 'center' }}>
          <Text style={{ fontSize: 32 }}>🐾</Text>
          <Text style={[styles.reportSpecies, { color: theme.textSecondary, textAlign: 'center', marginTop: 6 }]}>
            You haven't reported any animals yet.
          </Text>
        </Card>
      ) : (
        reports.map((r) => (
          <TouchableOpacity key={r.id} activeOpacity={0.8} onPress={() => openDetail(r)}>
            <Card style={styles.reportCard}>
              <View style={styles.reportRow}>
                {r.image_url ? <Image source={{ uri: r.image_url }} style={styles.thumb} /> : (
                  <View style={[styles.thumb, styles.thumbEmpty, { backgroundColor: theme.surface }]}><Text>🐾</Text></View>
                )}
                <View style={{ flex: 1 }}>
                  <Text style={[styles.reportNum, { color: theme.text }]}>{r.report_number}</Text>
                  <Text style={[styles.reportSpecies, { color: theme.textSecondary }]} numberOfLines={2}>
                    {[r.species, r.animal_condition || r.description].filter(Boolean).join(' — ')}
                  </Text>
                  {r.address && <Text style={[styles.reportAddr, { color: theme.textSecondary }]} numberOfLines={1}>📍 {r.address}</Text>}
                  <Text style={[styles.reportAddr, { color: theme.textSecondary }]}>
                    🕒 {timeAgo(r.created_at)}{r.assignee?.name ? ` · 🤝 ${r.assignee.name}` : ''}
                  </Text>
                </View>
                <View style={{ alignItems: 'flex-end', gap: 6 }}>
                  <Badge status={r.status} />
                  {r.urgency && <Badge status={r.urgency} />}
                </View>
              </View>
            </Card>
          </TouchableOpacity>
        ))
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { padding: 20, paddingTop: 60, paddingBottom: 40 },
  title: { fontSize: 24, fontWeight: '800', marginBottom: 6 },
  subtitle: { fontSize: 13, lineHeight: 20, marginBottom: 20 },
  formTitle: { fontSize: 16, fontWeight: '700', marginBottom: 12 },
  label: { fontSize: 13, fontWeight: '600', marginBottom: 8 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 14 },
  chip: { borderWidth: 1.5, borderRadius: 20, paddingVertical: 8, paddingHorizontal: 14 },
  chipText: { fontSize: 13, fontWeight: '600' },
  row2: { flexDirection: 'row', gap: 10 },
  preview: { width: '100%', height: 200, borderRadius: 12, marginBottom: 10 },
  locHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 },
  locRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 10 },
  locText: { fontSize: 12 },
  coordBox: { borderRadius: 10, padding: 10, marginBottom: 12 },
  coordText: { fontSize: 14, fontWeight: '700', fontVariant: ['tabular-nums'] },
  trackRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  sectionTitle: { fontSize: 17, fontWeight: '700', marginTop: 16, marginBottom: 12 },
  reportCard: { marginBottom: 8 },
  reportRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  thumb: { width: 52, height: 52, borderRadius: 10 },
  thumbEmpty: { alignItems: 'center', justifyContent: 'center' },
  reportNum: { fontSize: 14, fontWeight: '700', marginBottom: 3 },
  reportSpecies: { fontSize: 12, lineHeight: 18 },
  reportAddr: { fontSize: 11, marginTop: 4 },
  successWrap: { alignItems: 'center', paddingTop: 30 },
  successEmoji: { fontSize: 64, marginBottom: 12 },
  idCard: { width: '100%', alignItems: 'center', borderWidth: 2, marginVertical: 16, paddingVertical: 24 },
  idCaption: { fontSize: 11, fontWeight: '700', letterSpacing: 1.2 },
  idText: { fontSize: 32, fontWeight: '900', letterSpacing: 2, marginTop: 8 },
  idHint: { fontSize: 11, marginTop: 6 },
  fullBtn: { width: '100%', marginBottom: 10 },
});
