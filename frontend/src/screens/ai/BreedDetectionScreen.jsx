import React, { useState } from 'react';
import { View, Text, StyleSheet, ScrollView, TouchableOpacity, Image, Alert, ActivityIndicator } from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import { useTheme } from '../../context/ThemeContext';
import { aiApi } from '../../api/index';
import { Card } from '../../components/Card';
import { Button } from '../../components/Button';

export default function BreedDetectionScreen({ navigation }) {
  const { theme } = useTheme();
  const [imageUri, setImageUri] = useState(null);
  const [result, setResult] = useState(null);
  const [loading, setLoading] = useState(false);

  const pickImage = async (fromCamera = false) => {
    const perm = fromCamera ? await ImagePicker.requestCameraPermissionsAsync() : await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!perm.granted) return Alert.alert('Permission Required');
    const res = fromCamera
      ? await ImagePicker.launchCameraAsync({ quality: 0.85 })
      : await ImagePicker.launchImageLibraryAsync({ quality: 0.85 });
    if (!res.canceled && res.assets?.[0]) { setImageUri(res.assets[0].uri); setResult(null); }
  };

  const analyze = async () => {
    if (!imageUri) return Alert.alert('No Image', 'Please select a pet photo first.');
    setLoading(true);
    try {
      const formData = new FormData();
      formData.append('image', { uri: imageUri, type: 'image/jpeg', name: 'pet.jpg' });
      const response = await aiApi.detectBreed(formData);
      setResult(response.data.prediction?.result || response.data);
    } catch (err) {
      Alert.alert('Error', err.message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <ScrollView style={{ flex: 1, backgroundColor: theme.background }} contentContainerStyle={styles.container}>
      <TouchableOpacity onPress={() => navigation.goBack()}><Text style={[styles.back, { color: theme.primary }]}>← Back</Text></TouchableOpacity>
      <Text style={[styles.title, { color: theme.text }]}>🐶 Breed Detection</Text>
      <Text style={[styles.subtitle, { color: theme.textSecondary }]}>Upload a photo to identify your pet's breed using AI</Text>

      {imageUri ? (
        <Card style={styles.imageCard}>
          <Image source={{ uri: imageUri }} style={styles.img} resizeMode="cover" />
        </Card>
      ) : (
        <Card style={styles.placeholderCard}>
          <Text style={styles.placeholderEmoji}>🐾</Text>
          <Text style={[styles.placeholderText, { color: theme.textSecondary }]}>No photo selected</Text>
        </Card>
      )}

      <View style={styles.row}>
        <Button title="📷 Camera" onPress={() => pickImage(true)} variant="secondary" style={{ flex: 1 }} />
        <Button title="🖼️ Gallery" onPress={() => pickImage(false)} variant="secondary" style={{ flex: 1 }} />
      </View>
      <Button title="🔍 Identify Breed" onPress={analyze} disabled={!imageUri} loading={loading} size="lg" style={{ marginBottom: 16 }} />

      {loading && (
        <Card style={styles.loadingCard}>
          <ActivityIndicator size="large" color={theme.primary} />
          <Text style={[styles.loadingText, { color: theme.textSecondary }]}>Identifying breed...</Text>
        </Card>
      )}

      {result && (
        <Card style={[styles.resultCard, { borderColor: theme.primary }]}>
          <Text style={[styles.breedName, { color: theme.primary }]}>{result.breed}</Text>
          <Text style={[styles.species, { color: theme.textSecondary }]}>{result.species} {result.is_mixed ? '(Mixed Breed)' : ''}</Text>
          <Text style={[styles.conf, { color: theme.textSecondary }]}>Confidence: {(result.confidence * 100).toFixed(1)}%</Text>

          {result.top_breeds && (
            <View style={{ marginTop: 16 }}>
              <Text style={[styles.chartTitle, { color: theme.text }]}>Top Breed Matches</Text>
              {result.top_breeds.map((b, i) => (
                <View key={i} style={styles.breedRow}>
                  <Text style={[styles.breedLabel, { color: theme.text }]}>#{i + 1} {b.breed}</Text>
                  <Text style={[styles.breedConf, { color: theme.primary }]}>{(b.confidence * 100).toFixed(1)}%</Text>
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
  back: { fontSize: 15, fontWeight: '600', marginBottom: 12 },
  title: { fontSize: 24, fontWeight: '800', marginBottom: 6 },
  subtitle: { fontSize: 13, lineHeight: 20, marginBottom: 20 },
  imageCard: { padding: 0, overflow: 'hidden', marginBottom: 16 },
  img: { width: '100%', height: 220, borderRadius: 16 },
  placeholderCard: { alignItems: 'center', paddingVertical: 50, marginBottom: 16 },
  placeholderEmoji: { fontSize: 56, marginBottom: 8 },
  placeholderText: { fontSize: 14 },
  row: { flexDirection: 'row', gap: 10, marginBottom: 10 },
  loadingCard: { alignItems: 'center', paddingVertical: 30, marginBottom: 16 },
  loadingText: { marginTop: 12, fontSize: 14 },
  resultCard: { borderWidth: 2, marginBottom: 16 },
  breedName: { fontSize: 28, fontWeight: '900', marginBottom: 4 },
  species: { fontSize: 14, marginBottom: 4 },
  conf: { fontSize: 13, marginBottom: 8 },
  chartTitle: { fontSize: 14, fontWeight: '700', marginBottom: 12 },
  breedRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: 'rgba(0,0,0,0.06)' },
  breedLabel: { fontSize: 14 },
  breedConf: { fontSize: 14, fontWeight: '700' },
});
