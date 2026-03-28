import React, { useState } from 'react';
import {
  View, Text, StyleSheet, ScrollView, TouchableOpacity, Image, Alert, ActivityIndicator,
} from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import { useTheme } from '../../context/ThemeContext';
import { aiApi } from '../../api/index';
import { Card } from '../../components/Card';
import { Button } from '../../components/Button';

export default function EyeDiseaseDetectionScreen({ navigation }) {
  const { theme } = useTheme();
  const [imageUri, setImageUri] = useState(null);
  const [result, setResult] = useState(null);
  const [loading, setLoading] = useState(false);

  const pickImage = async (fromCamera = false) => {
    const perm = fromCamera
      ? await ImagePicker.requestCameraPermissionsAsync()
      : await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!perm.granted) return Alert.alert('Permission Required');

    const res = fromCamera
      ? await ImagePicker.launchCameraAsync({ quality: 0.85 })
      : await ImagePicker.launchImageLibraryAsync({ mediaTypes: ImagePicker.MediaTypeOptions.Images, quality: 0.85 });

    if (!res.canceled && res.assets?.[0]) {
      setImageUri(res.assets[0].uri);
      setResult(null);
    }
  };

  const analyze = async () => {
    if (!imageUri) return Alert.alert('No Image', 'Please select or capture a pet eye image first.');
    setLoading(true);
    try {
      const formData = new FormData();
      formData.append('image', { uri: imageUri, type: 'image/jpeg', name: 'eye.jpg' });
      const response = await aiApi.detectEyeDisease(formData);
      setResult(response.data.prediction?.result || response.data);
    } catch (err) {
      Alert.alert('Error', err.message);
    } finally {
      setLoading(false);
    }
  };

  const SEVERITY_COLORS = { Low: '#22c55e', Mild: '#eab308', Moderate: '#f97316', Severe: '#ef4444' };

  return (
    <ScrollView style={{ flex: 1, backgroundColor: theme.background }} contentContainerStyle={styles.container}>
      <View style={styles.header}>
        <TouchableOpacity onPress={() => navigation.goBack()}><Text style={[styles.backText, { color: theme.primary }]}>← Back</Text></TouchableOpacity>
        <Text style={[styles.title, { color: theme.text }]}>👁️ Eye Disease Detection</Text>
        <Text style={[styles.subtitle, { color: theme.textSecondary }]}>Upload or capture your pet's eye photo for AI analysis</Text>
      </View>

      {/* Image preview */}
      {imageUri ? (
        <Card style={styles.imageCard}>
          <Image source={{ uri: imageUri }} style={styles.previewImage} resizeMode="cover" />
        </Card>
      ) : (
        <Card style={styles.placeholderCard}>
          <Text style={styles.placeholderEmoji}>👁️</Text>
          <Text style={[styles.placeholderText, { color: theme.textSecondary }]}>No image selected</Text>
        </Card>
      )}

      {/* Buttons */}
      <View style={styles.buttonRow}>
        <Button title="📷 Camera" onPress={() => pickImage(true)} variant="secondary" style={{ flex: 1 }} />
        <Button title="🖼️ Gallery" onPress={() => pickImage(false)} variant="secondary" style={{ flex: 1 }} />
      </View>
      <Button title="🔍 Analyze Eye" onPress={analyze} disabled={!imageUri} loading={loading} size="lg" style={{ marginBottom: 16 }} />

      {/* Loading */}
      {loading && (
        <Card style={styles.loadingCard}>
          <ActivityIndicator size="large" color={theme.primary} />
          <Text style={[styles.loadingText, { color: theme.textSecondary }]}>Scanning for eye diseases...</Text>
        </Card>
      )}

      {/* Result */}
      {result && (
        <Card style={styles.resultCard}>
          <View style={styles.resultHeader}>
            <Text style={[styles.diseaseLabel, { color: result.disease === 'Healthy' ? theme.success : theme.error }]}>
              {result.disease === 'Healthy' ? '✅' : '⚠️'} {result.disease}
            </Text>
            <View style={[styles.severityBadge, { backgroundColor: SEVERITY_COLORS[result.severity] || '#64748b' }]}>
              <Text style={styles.severityText}>{result.severity}</Text>
            </View>
          </View>
          <Text style={[styles.confidence, { color: theme.textSecondary }]}>
            Confidence: {(result.confidence * 100).toFixed(1)}%
          </Text>
          {result.recommendation && (
            <View style={[styles.recBox, { backgroundColor: theme.primaryLight }]}>
              <Text style={[styles.recText, { color: theme.primary }]}>💊 {result.recommendation}</Text>
            </View>
          )}
          {result.all_diseases && (
            <View style={{ marginTop: 16 }}>
              <Text style={[styles.chartTitle, { color: theme.text }]}>Detection Scores</Text>
              {Object.entries(result.all_diseases).sort(([, a], [, b]) => b - a).map(([d, s]) => (
                <View key={d} style={styles.barRow}>
                  <Text style={[styles.barLabel, { color: theme.textSecondary }]}>{d}</Text>
                  <View style={[styles.barTrack, { backgroundColor: theme.border }]}>
                    <View style={[styles.barFill, { width: `${(s * 100).toFixed(0)}%`, backgroundColor: d === 'Healthy' ? '#22c55e' : '#ef4444' }]} />
                  </View>
                  <Text style={[styles.barPct, { color: theme.textSecondary }]}>{(s * 100).toFixed(0)}%</Text>
                </View>
              ))}
            </View>
          )}
        </Card>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { padding: 20, paddingTop: 60, paddingBottom: 40 },
  header: { marginBottom: 20 },
  backText: { fontSize: 15, fontWeight: '600', marginBottom: 10 },
  title: { fontSize: 24, fontWeight: '800', marginBottom: 6 },
  subtitle: { fontSize: 13, lineHeight: 20 },
  imageCard: { padding: 0, overflow: 'hidden', marginBottom: 16 },
  previewImage: { width: '100%', height: 220, borderRadius: 16 },
  placeholderCard: { alignItems: 'center', paddingVertical: 50, marginBottom: 16 },
  placeholderEmoji: { fontSize: 56, marginBottom: 8 },
  placeholderText: { fontSize: 14 },
  buttonRow: { flexDirection: 'row', gap: 10, marginBottom: 10 },
  loadingCard: { alignItems: 'center', paddingVertical: 30, marginBottom: 16 },
  loadingText: { marginTop: 12, fontSize: 14 },
  resultCard: { marginBottom: 16 },
  resultHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 },
  diseaseLabel: { fontSize: 20, fontWeight: '800' },
  severityBadge: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: 20 },
  severityText: { color: '#fff', fontSize: 11, fontWeight: '700' },
  confidence: { fontSize: 13, marginBottom: 12 },
  recBox: { padding: 12, borderRadius: 10, marginBottom: 8 },
  recText: { fontSize: 13, lineHeight: 20, fontWeight: '500' },
  chartTitle: { fontSize: 14, fontWeight: '700', marginBottom: 12 },
  barRow: { flexDirection: 'row', alignItems: 'center', marginBottom: 8, gap: 8 },
  barLabel: { width: 90, fontSize: 11 },
  barTrack: { flex: 1, height: 8, borderRadius: 4, overflow: 'hidden' },
  barFill: { height: '100%', borderRadius: 4 },
  barPct: { width: 36, textAlign: 'right', fontSize: 11 },
});
