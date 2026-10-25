import React, { useCallback, useEffect, useState } from 'react';
import {
  View, Text, StyleSheet, ScrollView, TouchableOpacity, Alert, ActivityIndicator, Linking,
} from 'react-native';
import { useTheme } from '../context/ThemeContext';
import { ocrApi } from '../api/index';
import { Card } from '../components/Card';
import { Button } from '../components/Button';
import { Input } from '../components/Input';
import { Badge } from '../components/Badge';
import {
  RECORD_TYPES, TEXT_FIELDS, OCR_STATUS, recordEmoji, formatDate, isIsoDate, visibleStructured,
  formatMedication, medsToText, textToMeds, labsToText, textToLabs, isPdfRecord,
} from '../utils/medicalRecords';

const buildDraft = (record) => {
  const sd = visibleStructured(record?.structured_data);
  const fields = {};
  TEXT_FIELDS.forEach(({ key }) => { fields[key] = sd[key] != null ? String(sd[key]) : ''; });
  return {
    record_type: record?.record_type || 'Other',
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

export default function MedicalRecordDetailScreen({ navigation, route }) {
  const { theme } = useTheme();
  const { recordId, record: initialRecord, justUploaded } = route.params || {};
  const [record, setRecord] = useState(initialRecord || null);
  const [loading, setLoading] = useState(!initialRecord);
  const [error, setError] = useState(null);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(() => buildDraft(initialRecord));
  const [saving, setSaving] = useState(false);
  const [reprocessing, setReprocessing] = useState(false);
  const [showRaw, setShowRaw] = useState(false);

  const id = recordId || initialRecord?.id;

  const load = useCallback(async () => {
    if (!id) return;
    try {
      const res = await ocrApi.getRecord(id);
      setRecord(res.data.record);
      setError(null);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => { load(); }, [load]);

  const startEdit = () => { setDraft(buildDraft(record)); setEditing(true); };
  const setField = (key, value) => setDraft((d) => ({ ...d, fields: { ...d.fields, [key]: value } }));

  const save = async () => {
    if (draft.visit_date && !isIsoDate(draft.visit_date.trim())) {
      return Alert.alert('Invalid date', 'Visit date must be YYYY-MM-DD.');
    }
    if (draft.fields.follow_up_date && !isIsoDate(draft.fields.follow_up_date.trim())) {
      return Alert.alert('Invalid date', 'Follow-up date must be YYYY-MM-DD.');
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

    setSaving(true);
    try {
      const res = await ocrApi.updateRecord(record.id, {
        record_type: draft.record_type,
        vet_name: draft.vet_name.trim() || null,
        visit_date: draft.visit_date.trim() || null,
        summary: draft.summary.trim() || null,
        structured_data: structured,
      });
      setRecord(res.data.record);
      setEditing(false);
    } catch (err) {
      Alert.alert('Save failed', err.message);
    } finally {
      setSaving(false);
    }
  };

  const reprocess = async () => {
    setReprocessing(true);
    try {
      const res = await ocrApi.reprocess(record.id);
      setRecord(res.data.record);
      if (res.data.success === false) {
        Alert.alert('Text not extracted', res.data.message || res.data.ocr?.message || 'OCR failed again. You can fill in the details by hand.');
      }
    } catch (err) {
      Alert.alert('Reprocess failed', err.message);
    } finally {
      setReprocessing(false);
    }
  };

  const confirmDelete = () => {
    Alert.alert('Delete record?', 'This record and its document will be permanently deleted.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: async () => {
          try {
            await ocrApi.deleteRecord(record.id);
            navigation.goBack();
          } catch (err) {
            Alert.alert('Error', err.message);
          }
        },
      },
    ]);
  };

  const openDocument = () => {
    if (!record?.document_url) return;
    Linking.openURL(record.document_url).catch(() => Alert.alert('Error', 'Could not open the document.'));
  };

  if (loading) {
    return (
      <View style={[styles.center, { backgroundColor: theme.background }]}>
        <ActivityIndicator color={theme.primary} size="large" />
      </View>
    );
  }
  if (!record) {
    return (
      <View style={[styles.center, { backgroundColor: theme.background, padding: 24 }]}>
        <Text style={{ color: theme.error, marginBottom: 12, textAlign: 'center' }}>⚠️ {error || 'Record not found'}</Text>
        <Button title="← Back" variant="secondary" onPress={() => navigation.goBack()} />
      </View>
    );
  }

  const sd = visibleStructured(record.structured_data);
  const meta = record.structured_data?._meta || {};
  const status = OCR_STATUS[record.ocr_status] || OCR_STATUS.completed;
  const textRows = TEXT_FIELDS.filter(({ key }) => sd[key]);
  const meds = Array.isArray(sd.medications) ? sd.medications : [];
  const vaccs = Array.isArray(sd.vaccinations) ? sd.vaccinations : [];
  const labs = sd.lab_results && typeof sd.lab_results === 'object' ? Object.entries(sd.lab_results) : [];
  const hasStructured = textRows.length || meds.length || vaccs.length || labs.length;

  const Row = ({ label, value }) => (
    <View style={[styles.fieldRow, { borderBottomColor: theme.border }]}>
      <Text style={[styles.fieldKey, { color: theme.textSecondary }]}>{label}</Text>
      <Text style={[styles.fieldVal, { color: theme.text }]}>{value}</Text>
    </View>
  );

  return (
    <ScrollView style={{ flex: 1, backgroundColor: theme.background }} contentContainerStyle={styles.container} keyboardShouldPersistTaps="handled">
      <TouchableOpacity onPress={() => navigation.goBack()}><Text style={[styles.back, { color: theme.primary }]}>← Back</Text></TouchableOpacity>

      <View style={styles.header}>
        <Text style={styles.headerEmoji}>{recordEmoji(record.record_type)}</Text>
        <View style={{ flex: 1 }}>
          <Text style={[styles.title, { color: theme.text }]}>{record.record_type || 'Medical record'}</Text>
          <Text style={{ color: theme.textSecondary, fontSize: 13 }}>
            {record.pet?.name ? `🐾 ${record.pet.name}` : '📁 General record'}
            {record.visit_date ? `  ·  📅 ${formatDate(record.visit_date)}` : ''}
          </Text>
          {record.vet_name ? <Text style={{ color: theme.textSecondary, fontSize: 13 }}>👨‍⚕️ {record.vet_name}</Text> : null}
        </View>
        <Badge label={status.label} status={status.status} />
      </View>

      {justUploaded && record.ocr_status === 'completed' && (
        <Card style={[styles.notice, { backgroundColor: theme.primaryLight, borderColor: theme.primary }]}>
          <Text style={{ color: theme.text, fontSize: 13 }}>
            ✅ Report saved and read{meta.confidence != null ? ` (${Math.round(meta.confidence * 100)}% OCR confidence)` : ''}. Please check the details below and tap ✏️ Edit to correct anything.
          </Text>
        </Card>
      )}

      {record.ocr_status === 'failed' && (
        <Card style={[styles.notice, { borderColor: theme.error }]}>
          <Text style={{ color: theme.text, fontSize: 13, marginBottom: 10 }}>
            ⚠️ Text could not be extracted from this document. Retry OCR, or tap ✏️ Edit to enter the details by hand.
          </Text>
          <Button title="🔄 Retry OCR" onPress={reprocess} loading={reprocessing} size="sm" />
        </Card>
      )}

      {!editing ? (
        <>
          <Card>
            <Text style={[styles.cardTitle, { color: theme.text }]}>🧾 Summary</Text>
            <Text style={[styles.summary, { color: theme.text }]}>
              {record.summary || 'No summary available yet.'}
            </Text>
          </Card>

          <Card>
            <Text style={[styles.cardTitle, { color: theme.text }]}>📋 Extracted Details</Text>
            {!hasStructured ? (
              <Text style={{ color: theme.textSecondary, fontSize: 13 }}>No structured fields were recognised. Tap ✏️ Edit to add them.</Text>
            ) : (
              <>
                {record.visit_date ? <Row label="Visit Date" value={formatDate(record.visit_date)} /> : null}
                {record.vet_name ? <Row label="Veterinarian" value={record.vet_name} /> : null}
                {textRows.map(({ key, label }) => (
                  <Row key={key} label={label} value={key === 'follow_up_date' ? formatDate(sd[key]) : String(sd[key])} />
                ))}
              </>
            )}
            {meds.length > 0 && (
              <View style={styles.listBlock}>
                <Text style={[styles.listTitle, { color: theme.text }]}>💊 Medications</Text>
                {meds.map((m, i) => (
                  <View key={`${m.name}-${i}`} style={[styles.medItem, { backgroundColor: theme.background }]}>
                    <Text style={[styles.medName, { color: theme.text }]}>{m.name || formatMedication(m)}</Text>
                    <Text style={{ color: theme.textSecondary, fontSize: 12 }}>
                      {[m.dosage, m.frequency, m.duration && `for ${m.duration}`].filter(Boolean).join(' · ') || 'Dosage not specified'}
                    </Text>
                  </View>
                ))}
              </View>
            )}
            {vaccs.length > 0 && (
              <View style={styles.listBlock}>
                <Text style={[styles.listTitle, { color: theme.text }]}>💉 Vaccinations</Text>
                <View style={styles.chips}>
                  {vaccs.map((v, i) => <Badge key={`${v}-${i}`} label={String(v)} />)}
                </View>
              </View>
            )}
            {labs.length > 0 && (
              <View style={styles.listBlock}>
                <Text style={[styles.listTitle, { color: theme.text }]}>🧪 Lab Results</Text>
                {labs.map(([k, v]) => <Row key={k} label={k} value={String(v)} />)}
              </View>
            )}
          </Card>

          {record.extracted_text ? (
            <Card>
              <TouchableOpacity onPress={() => setShowRaw((s) => !s)} style={styles.rawToggle}>
                <Text style={[styles.cardTitle, { color: theme.text, marginBottom: 0 }]}>🔤 Raw Extracted Text</Text>
                <Text style={{ color: theme.primary, fontWeight: '700' }}>{showRaw ? 'Hide ▲' : 'Show ▼'}</Text>
              </TouchableOpacity>
              {showRaw && (
                <View style={[styles.textBox, { backgroundColor: theme.background }]}>
                  <Text selectable style={[styles.rawText, { color: theme.text }]}>{record.extracted_text}</Text>
                </View>
              )}
            </Card>
          ) : null}

          <View style={styles.actions}>
            <Button title="✏️ Edit" onPress={startEdit} style={styles.actionBtn} />
            {record.document_url ? (
              <Button title={isPdfRecord(record) ? '📕 Open PDF' : '🖼️ Open Original'} variant="secondary" onPress={openDocument} style={styles.actionBtn} />
            ) : null}
          </View>
          {record.ocr_status !== 'failed' && record.document_url ? (
            <Button title="🔄 Re-run OCR" variant="ghost" onPress={() => Alert.alert('Re-run OCR?', 'Extracted details and summary will be replaced with a fresh scan of the document.', [
              { text: 'Cancel', style: 'cancel' },
              { text: 'Re-run', onPress: reprocess },
            ])} loading={reprocessing} style={{ marginBottom: 10 }} />
          ) : null}
          <Button title="🗑️ Delete Record" variant="danger" onPress={confirmDelete} />
          {meta.pages ? (
            <Text style={[styles.metaText, { color: theme.textSecondary }]}>
              {meta.pages} page{meta.pages === 1 ? '' : 's'} processed{meta.confidence != null ? ` · ${Math.round(meta.confidence * 100)}% confidence` : ''}
            </Text>
          ) : null}
        </>
      ) : (
        <>
          <Card>
            <Text style={[styles.cardTitle, { color: theme.text }]}>✏️ Correct Record</Text>
            <Text style={[styles.fieldLabel, { color: theme.textSecondary }]}>Record Type</Text>
            <View style={styles.chips}>
              {RECORD_TYPES.map((t) => {
                const active = draft.record_type === t.key;
                return (
                  <TouchableOpacity
                    key={t.key}
                    onPress={() => setDraft((d) => ({ ...d, record_type: t.key }))}
                    style={[styles.chip, { borderColor: active ? theme.primary : theme.border, backgroundColor: active ? theme.primaryLight : theme.surface }]}
                  >
                    <Text style={{ color: active ? theme.primary : theme.text, fontWeight: active ? '700' : '500', fontSize: 13 }}>{t.emoji} {t.key}</Text>
                  </TouchableOpacity>
                );
              })}
            </View>
            <Input label="Vet Name" value={draft.vet_name} onChangeText={(v) => setDraft((d) => ({ ...d, vet_name: v }))} autoCapitalize="words" />
            <Input label="Visit Date" placeholder="YYYY-MM-DD" value={draft.visit_date} onChangeText={(v) => setDraft((d) => ({ ...d, visit_date: v }))} />
            <Input label="Summary" value={draft.summary} onChangeText={(v) => setDraft((d) => ({ ...d, summary: v }))} multiline numberOfLines={4} autoCapitalize="sentences" />
          </Card>
          <Card>
            <Text style={[styles.cardTitle, { color: theme.text }]}>📋 Details</Text>
            {TEXT_FIELDS.map(({ key, label, multiline, placeholder }) => (
              <Input
                key={key}
                label={label}
                placeholder={placeholder}
                value={draft.fields[key]}
                onChangeText={(v) => setField(key, v)}
                multiline={multiline}
                numberOfLines={multiline ? 3 : 1}
                autoCapitalize="sentences"
              />
            ))}
            <Input
              label="Medications (one per line: name | dosage | frequency | duration)"
              placeholder="Amoxicillin | 250 mg | twice daily | 7 days"
              value={draft.medications}
              onChangeText={(v) => setDraft((d) => ({ ...d, medications: v }))}
              multiline
              numberOfLines={4}
              autoCapitalize="sentences"
            />
            <Input
              label="Vaccinations (comma separated)"
              placeholder="Rabies, DHPP"
              value={draft.vaccinations}
              onChangeText={(v) => setDraft((d) => ({ ...d, vaccinations: v }))}
              autoCapitalize="words"
            />
            <Input
              label="Lab Results (one per line: test: value)"
              placeholder="Hemoglobin: 14.2 g/dL"
              value={draft.lab_results}
              onChangeText={(v) => setDraft((d) => ({ ...d, lab_results: v }))}
              multiline
              numberOfLines={3}
            />
          </Card>
          <View style={styles.actions}>
            <Button title="Cancel" variant="secondary" onPress={() => setEditing(false)} style={styles.actionBtn} disabled={saving} />
            <Button title="💾 Save" onPress={save} loading={saving} style={styles.actionBtn} />
          </View>
        </>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  container: { padding: 20, paddingTop: 60, paddingBottom: 40 },
  back: { fontSize: 15, fontWeight: '600', marginBottom: 12 },
  header: { flexDirection: 'row', alignItems: 'flex-start', gap: 12, marginBottom: 12 },
  headerEmoji: { fontSize: 36 },
  title: { fontSize: 22, fontWeight: '800', marginBottom: 4 },
  notice: { borderWidth: 1.5 },
  cardTitle: { fontSize: 16, fontWeight: '700', marginBottom: 10 },
  summary: { fontSize: 14, lineHeight: 21 },
  fieldRow: { flexDirection: 'row', paddingVertical: 8, borderBottomWidth: StyleSheet.hairlineWidth, gap: 12 },
  fieldKey: { flex: 2, fontSize: 13 },
  fieldVal: { flex: 3, fontSize: 13, fontWeight: '600', textAlign: 'right' },
  listBlock: { marginTop: 14 },
  listTitle: { fontSize: 14, fontWeight: '700', marginBottom: 8 },
  medItem: { borderRadius: 10, padding: 10, marginBottom: 6 },
  medName: { fontSize: 14, fontWeight: '700', marginBottom: 2 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 12 },
  chip: { paddingHorizontal: 12, paddingVertical: 7, borderRadius: 20, borderWidth: 1.5 },
  fieldLabel: { fontSize: 12, fontWeight: '600', marginBottom: 8, textTransform: 'uppercase', letterSpacing: 0.5 },
  rawToggle: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  textBox: { borderRadius: 10, padding: 12, marginTop: 10 },
  rawText: { fontSize: 12, lineHeight: 18, fontFamily: 'monospace' },
  actions: { flexDirection: 'row', gap: 10, marginTop: 8, marginBottom: 10 },
  actionBtn: { flex: 1 },
  metaText: { fontSize: 11, textAlign: 'center', marginTop: 12 },
});
