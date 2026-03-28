import React, { useState } from 'react';
import { View, Text, StyleSheet, ScrollView, TouchableOpacity, Alert, ActivityIndicator } from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import * as DocumentPicker from 'expo-document-picker';
import { useTheme } from '../context/ThemeContext';
import { ocrApi } from '../api/index';
import { petApi } from '../api/index';
import { Card } from '../components/Card';
import { Button } from '../components/Button';
import { Input } from '../components/Input';

export default function OCRMedicalRecordsScreen({ navigation }) {
  const { theme } = useTheme();
  const [file, setFile] = useState(null);
  const [result, setResult] = useState(null);
  const [loading, setLoading] = useState(false);
  const [meta, setMeta] = useState({ pet_id: '', record_type: 'General Checkup', vet_name: '', visit_date: '' });

  const pickDocument = async () => {
    const res = await DocumentPicker.getDocumentAsync({ type: ['image/*', 'application/pdf'] });
    if (!res.canceled && res.assets?.[0]) setFile(res.assets[0]);
  };

  const upload = async () => {
    if (!file) return Alert.alert('No File', 'Please select a document first.');
    setLoading(true);
    try {
      const formData = new FormData();
      formData.append('document', { uri: file.uri, type: file.mimeType, name: file.name });
      Object.entries(meta).forEach(([k, v]) => v && formData.append(k, v));
      const res = await ocrApi.upload(formData);
      setResult(res.data.record);
    } catch (err) {
      Alert.alert('Error', err.message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <ScrollView style={{ flex: 1, backgroundColor: theme.background }} contentContainerStyle={styles.container}>
      <TouchableOpacity onPress={() => navigation.goBack()}><Text style={[styles.back, { color: theme.primary }]}>← Back</Text></TouchableOpacity>
      <Text style={[styles.title, { color: theme.text }]}>📄 Medical Records (OCR)</Text>
      <Text style={[styles.subtitle, { color: theme.textSecondary }]}>Upload vet reports to extract and store structured data</Text>

      <Card>
        <Text style={[styles.cardTitle, { color: theme.text }]}>Record Details</Text>
        <Input label="Pet ID (optional)" placeholder="Leave blank for general" value={meta.pet_id} onChangeText={v => setMeta(m => ({ ...m, pet_id: v }))} />
        <Input label="Record Type" placeholder="General Checkup" value={meta.record_type} onChangeText={v => setMeta(m => ({ ...m, record_type: v }))} />
        <Input label="Vet Name" placeholder="Dr. Smith" value={meta.vet_name} onChangeText={v => setMeta(m => ({ ...m, vet_name: v }))} />
        <Input label="Visit Date" placeholder="2026-03-20" value={meta.visit_date} onChangeText={v => setMeta(m => ({ ...m, visit_date: v }))} />
      </Card>

      <Card style={styles.uploadCard}>
        {file ? (
          <View style={styles.filePreview}>
            <Text style={styles.fileEmoji}>📋</Text>
            <Text style={[styles.fileName, { color: theme.text }]}>{file.name}</Text>
          </View>
        ) : (
          <View style={styles.uploadPlaceholder}>
            <Text style={styles.uploadEmoji}>📥</Text>
            <Text style={[styles.uploadText, { color: theme.textSecondary }]}>No document selected</Text>
          </View>
        )}
        <Button title="📁 Select Document" onPress={pickDocument} variant="secondary" style={{ marginTop: 12 }} />
      </Card>

      <Button title="🔍 Upload & Extract" onPress={upload} loading={loading} size="lg" style={{ marginBottom: 16 }} />

      {result && (
        <Card style={[styles.resultCard, { borderColor: theme.primary }]}>
          <Text style={[styles.resultTitle, { color: theme.text }]}>Extracted Data</Text>
          {result.extracted_text && (
            <>
              <Text style={[styles.fieldLabel, { color: theme.textSecondary }]}>Raw Text</Text>
              <View style={[styles.textBox, { backgroundColor: theme.background }]}>
                <Text style={[styles.rawText, { color: theme.text }]}>{result.extracted_text}</Text>
              </View>
            </>
          )}
          {result.structured_data && Object.keys(result.structured_data).length > 0 && (
            <>
              <Text style={[styles.fieldLabel, { color: theme.textSecondary }]}>Structured Summary</Text>
              {Object.entries(result.structured_data).map(([k, v]) => (
                <View key={k} style={styles.fieldRow}>
                  <Text style={[styles.fieldKey, { color: theme.textSecondary }]}>{k.replace(/_/g, ' ')}</Text>
                  <Text style={[styles.fieldVal, { color: theme.text }]}>{Array.isArray(v) ? v.join(', ') : String(v)}</Text>
                </View>
              ))}
            </>
          )}
        </Card>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { padding: 20, paddingTop: 60, paddingBottom: 40 },
  back: { fontSize: 15, fontWeight: '600', marginBottom: 12 },
  title: { fontSize: 24, fontWeight: '800', marginBottom: 6 },
  subtitle: { fontSize: 13, lineHeight: 20, marginBottom: 20 },
  cardTitle: { fontSize: 16, fontWeight: '700', marginBottom: 12 },
  uploadCard: { marginBottom: 16 },
  uploadPlaceholder: { alignItems: 'center', paddingVertical: 24 },
  uploadEmoji: { fontSize: 40, marginBottom: 8 },
  uploadText: { fontSize: 14 },
  filePreview: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  fileEmoji: { fontSize: 32 },
  fileName: { flex: 1, fontSize: 14, fontWeight: '600' },
  resultCard: { borderWidth: 2 },
  resultTitle: { fontSize: 18, fontWeight: '800', marginBottom: 16 },
  fieldLabel: { fontSize: 12, fontWeight: '600', marginBottom: 6, textTransform: 'uppercase', letterSpacing: 0.5 },
  textBox: { borderRadius: 10, padding: 12, marginBottom: 16 },
  rawText: { fontSize: 12, lineHeight: 18, fontFamily: 'monospace' },
  fieldRow: { flexDirection: 'row', paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: 'rgba(0,0,0,0.06)' },
  fieldKey: { flex: 1, fontSize: 13, textTransform: 'capitalize' },
  fieldVal: { flex: 1, fontSize: 13, fontWeight: '600', textAlign: 'right' },
});
