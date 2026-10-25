import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  View, Text, StyleSheet, ScrollView, TouchableOpacity, Alert, ActivityIndicator, Image, RefreshControl,
} from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import * as DocumentPicker from 'expo-document-picker';
import { useFocusEffect } from '@react-navigation/native';
import { useTheme } from '../context/ThemeContext';
import { ocrApi } from '../api/index';
import { Card } from '../components/Card';
import { Button } from '../components/Button';
import { Input } from '../components/Input';
import { Badge } from '../components/Badge';
import { PetPicker } from '../components/PetPicker';
import {
  RECORD_TYPES, OCR_STATUS, recordEmoji, formatDate, groupByMonth, recordDate, isIsoDate,
} from '../utils/medicalRecords';

const MAX_FILE_BYTES = 20 * 1024 * 1024;
const ALLOWED_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];

const guessMime = (name = '', fallback = 'image/jpeg') => {
  const ext = String(name).split('.').pop().toLowerCase();
  return { pdf: 'application/pdf', png: 'image/png', webp: 'image/webp', jpg: 'image/jpeg', jpeg: 'image/jpeg' }[ext] || fallback;
};

export default function OCRMedicalRecordsScreen({ navigation, route }) {
  const { theme } = useTheme();
  const params = route?.params || {};
  const lockedPetId = params.petId || '';

  const [tab, setTab] = useState(params.initialTab || (lockedPetId ? 'history' : 'upload'));

  // ── Upload state ──
  const [file, setFile] = useState(null);
  const [meta, setMeta] = useState({ pet_id: lockedPetId, record_type: 'Checkup', vet_name: '', visit_date: '' });
  const [stage, setStage] = useState(null); // null | 'uploading' | 'extracting'
  const stageTimer = useRef(null);

  // ── History state ──
  const [filterPet, setFilterPet] = useState(lockedPetId);
  const [records, setRecords] = useState([]);
  const [loadingList, setLoadingList] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [listError, setListError] = useState(null);

  useEffect(() => () => clearTimeout(stageTimer.current), []);

  const loadRecords = useCallback(async (isRefresh = false) => {
    if (isRefresh) setRefreshing(true); else setLoadingList(true);
    setListError(null);
    try {
      const res = await ocrApi.list(filterPet ? { pet_id: filterPet } : undefined);
      setRecords(res.data.records || []);
    } catch (err) {
      setListError(err.message);
    } finally {
      setLoadingList(false);
      setRefreshing(false);
    }
  }, [filterPet]);

  // Reload whenever the history tab is shown (e.g. after editing/deleting in detail).
  useFocusEffect(useCallback(() => {
    if (tab === 'history') loadRecords();
  }, [tab, loadRecords]));

  // ── File selection ──
  const acceptAsset = (asset, kind) => {
    const name = asset.fileName || asset.name || `${kind}-${Date.now()}.${kind === 'pdf' ? 'pdf' : 'jpg'}`;
    let type = asset.mimeType || guessMime(name, kind === 'pdf' ? 'application/pdf' : 'image/jpeg');
    if (type === 'image/jpg') type = 'image/jpeg';
    if (type !== 'application/pdf' && !ALLOWED_IMAGE_TYPES.includes(type)) {
      Alert.alert('Unsupported file', 'Please choose a JPEG, PNG or WEBP image, or a PDF document.');
      return;
    }
    const size = asset.fileSize || asset.size;
    if (size && size > MAX_FILE_BYTES) {
      Alert.alert('File too large', 'Please choose a file smaller than 20 MB.');
      return;
    }
    setFile({ uri: asset.uri, name, type, size, isPdf: type === 'application/pdf' });
  };

  const imageOptions = {
    mediaTypes: ['images'],
    quality: 0.85,
    // iOS: hand us a JPEG instead of HEIC.
    preferredAssetRepresentationMode: ImagePicker.UIImagePickerPreferredAssetRepresentationMode?.Compatible,
  };

  const takePhoto = async () => {
    const perm = await ImagePicker.requestCameraPermissionsAsync();
    if (!perm.granted) return Alert.alert('Permission needed', 'Camera access is required to photograph a report.');
    const res = await ImagePicker.launchCameraAsync(imageOptions);
    if (!res.canceled && res.assets?.[0]) acceptAsset(res.assets[0], 'photo');
  };

  const pickImage = async () => {
    const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!perm.granted) return Alert.alert('Permission needed', 'Photo library access is required to choose a report.');
    const res = await ImagePicker.launchImageLibraryAsync(imageOptions);
    if (!res.canceled && res.assets?.[0]) acceptAsset(res.assets[0], 'image');
  };

  const pickDocument = async () => {
    const res = await DocumentPicker.getDocumentAsync({
      type: ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'],
      copyToCacheDirectory: true,
    });
    if (!res.canceled && res.assets?.[0]) acceptAsset(res.assets[0], res.assets[0].mimeType === 'application/pdf' ? 'pdf' : 'image');
  };

  // ── Upload ──
  const upload = async () => {
    if (!file) return Alert.alert('No document', 'Take a photo or choose an image/PDF first.');
    if (meta.visit_date && !isIsoDate(meta.visit_date)) {
      return Alert.alert('Invalid date', 'Visit date must be in YYYY-MM-DD format (or leave it blank to read it from the report).');
    }
    setStage('uploading');
    stageTimer.current = setTimeout(() => setStage('extracting'), 2500);
    try {
      const formData = new FormData();
      formData.append('document', { uri: file.uri, type: file.type, name: file.name });
      Object.entries(meta).forEach(([k, v]) => { if (v) formData.append(k, v); });
      const res = await ocrApi.upload(formData);
      const { record, ocr } = res.data;
      setFile(null);
      setMeta((m) => ({ ...m, vet_name: '', visit_date: '' }));
      if (ocr?.status === 'failed') {
        Alert.alert('Saved — text not extracted', `${ocr.message || 'OCR failed.'}\n\nThe document was saved. You can retry OCR or fill in the details by hand.`);
      }
      navigation.navigate('MedicalRecordDetail', { recordId: record.id, record, justUploaded: true });
    } catch (err) {
      Alert.alert('Upload failed', err.message || 'Could not upload the document.');
    } finally {
      clearTimeout(stageTimer.current);
      setStage(null);
    }
  };

  const confirmDelete = (record) => {
    Alert.alert('Delete record?', `"${record.record_type || 'Medical record'}" and its document will be permanently deleted.`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: async () => {
          try {
            await ocrApi.deleteRecord(record.id);
            setRecords((rs) => rs.filter((r) => r.id !== record.id));
          } catch (err) {
            Alert.alert('Error', err.message);
          }
        },
      },
    ]);
  };

  const busy = Boolean(stage);

  // ── Render helpers ──
  const renderUpload = () => (
    <>
      <Card>
        <Text style={[styles.cardTitle, { color: theme.text }]}>📥 Veterinary Report</Text>
        {file ? (
          <View style={styles.filePreview}>
            {file.isPdf ? (
              <Text style={styles.fileEmoji}>📕</Text>
            ) : (
              <Image source={{ uri: file.uri }} style={[styles.thumb, { borderColor: theme.border }]} />
            )}
            <View style={{ flex: 1 }}>
              <Text style={[styles.fileName, { color: theme.text }]} numberOfLines={2}>{file.name}</Text>
              <Text style={{ color: theme.textSecondary, fontSize: 12 }}>
                {file.isPdf ? 'PDF document' : 'Image'}{file.size ? ` · ${(file.size / 1024 / 1024).toFixed(1)} MB` : ''}
              </Text>
            </View>
            {!busy && (
              <TouchableOpacity onPress={() => setFile(null)}>
                <Text style={{ color: theme.error, fontWeight: '700' }}>✕</Text>
              </TouchableOpacity>
            )}
          </View>
        ) : (
          <View style={styles.uploadPlaceholder}>
            <Text style={styles.uploadEmoji}>🧾</Text>
            <Text style={[styles.uploadText, { color: theme.textSecondary }]}>
              Photograph a printed report or pick an image / PDF
            </Text>
          </View>
        )}
        <View style={styles.sourceRow}>
          <Button title="📷 Camera" onPress={takePhoto} variant="secondary" size="sm" disabled={busy} style={styles.sourceBtn} />
          <Button title="🖼️ Gallery" onPress={pickImage} variant="secondary" size="sm" disabled={busy} style={styles.sourceBtn} />
          <Button title="📁 PDF/File" onPress={pickDocument} variant="secondary" size="sm" disabled={busy} style={styles.sourceBtn} />
        </View>
        <Text style={[styles.tip, { color: theme.textSecondary }]}>
          Tip: lay the page flat, fill the frame and avoid shadows for the best text extraction.
        </Text>
      </Card>

      <Card>
        <Text style={[styles.cardTitle, { color: theme.text }]}>📝 Record Details</Text>
        {lockedPetId ? (
          <Text style={[styles.lockedPet, { color: theme.text }]}>🐾 Pet: <Text style={{ fontWeight: '700' }}>{params.petName || 'Selected pet'}</Text></Text>
        ) : (
          <PetPicker label="Pet (optional)" optional noneLabel="General record" value={meta.pet_id} onChange={(id) => setMeta((m) => ({ ...m, pet_id: id }))} />
        )}
        <Text style={[styles.fieldLabel, { color: theme.textSecondary }]}>Record Type</Text>
        <View style={styles.chips}>
          {RECORD_TYPES.map((t) => {
            const active = meta.record_type === t.key;
            return (
              <TouchableOpacity
                key={t.key}
                onPress={() => setMeta((m) => ({ ...m, record_type: t.key }))}
                style={[styles.chip, { borderColor: active ? theme.primary : theme.border, backgroundColor: active ? theme.primaryLight : theme.surface }]}
              >
                <Text style={{ color: active ? theme.primary : theme.text, fontWeight: active ? '700' : '500', fontSize: 13 }}>
                  {t.emoji} {t.key}
                </Text>
              </TouchableOpacity>
            );
          })}
        </View>
        <Input label="Vet Name (optional)" placeholder="Read from the report if blank" value={meta.vet_name} onChangeText={(v) => setMeta((m) => ({ ...m, vet_name: v }))} autoCapitalize="words" />
        <Input label="Visit Date (optional)" placeholder="YYYY-MM-DD — read from the report if blank" value={meta.visit_date} onChangeText={(v) => setMeta((m) => ({ ...m, visit_date: v.trim() }))} />
      </Card>

      {busy && (
        <Card style={[styles.progressCard, { borderColor: theme.primary }]}>
          <ActivityIndicator color={theme.primary} />
          <View style={{ flex: 1 }}>
            <Text style={[styles.progressTitle, { color: theme.text }]}>
              {stage === 'uploading' ? 'Uploading document…' : 'Reading the report…'}
            </Text>
            <Text style={{ color: theme.textSecondary, fontSize: 12 }}>
              {stage === 'uploading' ? 'Sending your file securely.' : 'Extracting text and structuring the data. PDFs can take up to a minute.'}
            </Text>
          </View>
        </Card>
      )}

      <Button title="🔍 Upload & Extract" onPress={upload} loading={busy} disabled={!file} size="lg" style={{ marginTop: 8, marginBottom: 16 }} />
    </>
  );

  const renderRecord = (record) => {
    const status = OCR_STATUS[record.ocr_status] || OCR_STATUS.completed;
    return (
      <TouchableOpacity
        key={record.id}
        activeOpacity={0.85}
        onPress={() => navigation.navigate('MedicalRecordDetail', { recordId: record.id, record })}
        onLongPress={() => confirmDelete(record)}
      >
        <Card style={styles.recordCard}>
          <View style={styles.recordHeader}>
            <Text style={styles.recordEmoji}>{recordEmoji(record.record_type)}</Text>
            <View style={{ flex: 1 }}>
              <Text style={[styles.recordTitle, { color: theme.text }]} numberOfLines={1}>{record.record_type || 'Medical record'}</Text>
              <Text style={{ color: theme.textSecondary, fontSize: 12 }} numberOfLines={1}>
                📅 {formatDate(recordDate(record))}{!record.visit_date ? ' (uploaded)' : ''}
                {record.pet?.name ? `  ·  🐾 ${record.pet.name}` : '  ·  General'}
              </Text>
              {record.vet_name ? (
                <Text style={{ color: theme.textSecondary, fontSize: 12 }} numberOfLines={1}>👨‍⚕️ {record.vet_name}</Text>
              ) : null}
            </View>
            <TouchableOpacity onPress={() => confirmDelete(record)} hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}>
              <Text style={styles.trash}>🗑️</Text>
            </TouchableOpacity>
          </View>
          {record.summary ? (
            <Text style={[styles.recordSummary, { color: theme.text }]} numberOfLines={3}>{record.summary}</Text>
          ) : null}
          {record.ocr_status !== 'completed' && <Badge label={status.label} status={status.status} style={{ marginTop: 8 }} />}
        </Card>
      </TouchableOpacity>
    );
  };

  const renderHistory = () => {
    const groups = groupByMonth(records);
    return (
      <>
        {!lockedPetId && (
          <Card>
            <PetPicker label="Filter by pet" optional noneLabel="All records" value={filterPet} onChange={setFilterPet} />
          </Card>
        )}
        {loadingList && !refreshing ? (
          <ActivityIndicator color={theme.primary} style={{ marginTop: 24 }} />
        ) : listError ? (
          <Card>
            <Text style={{ color: theme.error, marginBottom: 10 }}>⚠️ {listError}</Text>
            <Button title="Retry" variant="secondary" size="sm" onPress={() => loadRecords()} />
          </Card>
        ) : records.length === 0 ? (
          <Card style={styles.emptyCard}>
            <Text style={styles.uploadEmoji}>🗂️</Text>
            <Text style={[styles.uploadText, { color: theme.textSecondary }]}>No medical records yet.</Text>
            <Button title="➕ Upload a report" size="sm" onPress={() => setTab('upload')} style={{ marginTop: 12 }} />
          </Card>
        ) : (
          <>
            <Text style={[styles.countText, { color: theme.textSecondary }]}>
              {records.length} record{records.length === 1 ? '' : 's'} · tap to view, long-press to delete
            </Text>
            {groups.map((g) => (
              <View key={g.title}>
                <View style={styles.groupHeader}>
                  <View style={[styles.timelineDot, { backgroundColor: theme.primary }]} />
                  <Text style={[styles.groupTitle, { color: theme.text }]}>{g.title}</Text>
                </View>
                <View style={[styles.timeline, { borderLeftColor: theme.border }]}>
                  {g.data.map(renderRecord)}
                </View>
              </View>
            ))}
          </>
        )}
      </>
    );
  };

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: theme.background }}
      contentContainerStyle={styles.container}
      keyboardShouldPersistTaps="handled"
      refreshControl={tab === 'history' ? (
        <RefreshControl refreshing={refreshing} onRefresh={() => loadRecords(true)} tintColor={theme.primary} />
      ) : undefined}
    >
      <TouchableOpacity onPress={() => navigation.goBack()}><Text style={[styles.back, { color: theme.primary }]}>← Back</Text></TouchableOpacity>
      <Text style={[styles.title, { color: theme.text }]}>📄 Medical Records</Text>
      <Text style={[styles.subtitle, { color: theme.textSecondary }]}>
        {lockedPetId ? `Medical history for ${params.petName || 'this pet'}` : 'Upload vet reports — text is extracted automatically and stored as a digital record'}
      </Text>

      <View style={[styles.tabs, { backgroundColor: theme.surface, borderColor: theme.border }]}>
        {[{ key: 'upload', label: '📤 Upload' }, { key: 'history', label: '🗂️ History' }].map((t) => (
          <TouchableOpacity
            key={t.key}
            onPress={() => setTab(t.key)}
            style={[styles.tab, tab === t.key && { backgroundColor: theme.primary }]}
          >
            <Text style={{ color: tab === t.key ? '#fff' : theme.text, fontWeight: '700' }}>{t.label}</Text>
          </TouchableOpacity>
        ))}
      </View>

      {tab === 'upload' ? renderUpload() : renderHistory()}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { padding: 20, paddingTop: 60, paddingBottom: 40 },
  back: { fontSize: 15, fontWeight: '600', marginBottom: 12 },
  title: { fontSize: 24, fontWeight: '800', marginBottom: 6 },
  subtitle: { fontSize: 13, lineHeight: 20, marginBottom: 16 },
  tabs: { flexDirection: 'row', borderRadius: 12, borderWidth: 1, padding: 4, marginBottom: 12 },
  tab: { flex: 1, paddingVertical: 10, borderRadius: 9, alignItems: 'center' },
  cardTitle: { fontSize: 16, fontWeight: '700', marginBottom: 12 },
  uploadPlaceholder: { alignItems: 'center', paddingVertical: 18 },
  uploadEmoji: { fontSize: 40, marginBottom: 8, textAlign: 'center' },
  uploadText: { fontSize: 14, textAlign: 'center' },
  filePreview: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 6 },
  thumb: { width: 64, height: 84, borderRadius: 8, borderWidth: 1 },
  fileEmoji: { fontSize: 40 },
  fileName: { fontSize: 14, fontWeight: '600' },
  sourceRow: { flexDirection: 'row', gap: 8, marginTop: 12 },
  sourceBtn: { flex: 1, paddingHorizontal: 6 },
  tip: { fontSize: 11, marginTop: 10, lineHeight: 16 },
  lockedPet: { fontSize: 14, marginBottom: 12 },
  fieldLabel: { fontSize: 12, fontWeight: '600', marginBottom: 8, textTransform: 'uppercase', letterSpacing: 0.5 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 14 },
  chip: { paddingHorizontal: 12, paddingVertical: 7, borderRadius: 20, borderWidth: 1.5 },
  progressCard: { flexDirection: 'row', alignItems: 'center', gap: 12, borderWidth: 1.5 },
  progressTitle: { fontSize: 14, fontWeight: '700', marginBottom: 2 },
  emptyCard: { alignItems: 'center', paddingVertical: 28 },
  countText: { fontSize: 12, marginVertical: 8 },
  groupHeader: { flexDirection: 'row', alignItems: 'center', marginTop: 12, marginBottom: 4 },
  timelineDot: { width: 12, height: 12, borderRadius: 6, marginRight: 10 },
  groupTitle: { fontSize: 15, fontWeight: '800' },
  timeline: { borderLeftWidth: 2, marginLeft: 5, paddingLeft: 12 },
  recordCard: { paddingVertical: 12 },
  recordHeader: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  recordEmoji: { fontSize: 26 },
  recordTitle: { fontSize: 15, fontWeight: '700', marginBottom: 2 },
  recordSummary: { fontSize: 13, lineHeight: 19, marginTop: 8 },
  trash: { fontSize: 18 },
});
