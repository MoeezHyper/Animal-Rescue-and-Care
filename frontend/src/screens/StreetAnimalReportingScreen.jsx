import React, { useState, useEffect } from 'react';
import { View, Text, StyleSheet, ScrollView, TouchableOpacity, Alert, ActivityIndicator } from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import * as Location from 'expo-location';
import { useTheme } from '../context/ThemeContext';
import { reportApi } from '../api/index';
import { Card } from '../components/Card';
import { Button } from '../components/Button';
import { Input } from '../components/Input';
import { Badge } from '../components/Badge';

export default function StreetAnimalReportingScreen({ navigation }) {
  const { theme } = useTheme();
  const [reports, setReports] = useState([]);
  const [showForm, setShowForm] = useState(false);
  const [imageUri, setImageUri] = useState(null);
  const [loading, setLoading] = useState(false);
  const [fetching, setFetching] = useState(true);
  const [form, setForm] = useState({ species: '', description: '', address: '', latitude: null, longitude: null });

  useEffect(() => { loadReports(); }, []);

  const loadReports = async () => {
    setFetching(true);
    try {
      const res = await reportApi.getAll();
      setReports(res.data.reports || []);
    } catch (e) {} finally { setFetching(false); }
  };

  const getLocation = async () => {
    const { status } = await Location.requestForegroundPermissionsAsync();
    if (status !== 'granted') return Alert.alert('Permission Denied', 'Location permission needed.');
    const loc = await Location.getCurrentPositionAsync({});
    const addr = await Location.reverseGeocodeAsync(loc.coords);
    const addressStr = addr[0] ? `${addr[0].street}, ${addr[0].city}, ${addr[0].country}` : '';
    setForm(f => ({ ...f, latitude: loc.coords.latitude, longitude: loc.coords.longitude, address: addressStr }));
    Alert.alert('✅ Location captured', addressStr);
  };

  const pickImage = async () => {
    const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!perm.granted) return;
    const res = await ImagePicker.launchCameraAsync({ quality: 0.8 });
    if (!res.canceled) setImageUri(res.assets[0].uri);
  };

  const submit = async () => {
    if (!form.species || !form.description) return Alert.alert('Missing fields', 'Please fill species and description.');
    setLoading(true);
    try {
      const formData = new FormData();
      if (imageUri) formData.append('image', { uri: imageUri, type: 'image/jpeg', name: 'report.jpg' });
      Object.entries(form).forEach(([k, v]) => v != null && formData.append(k, String(v)));
      await reportApi.create(formData);
      Alert.alert('✅ Report Submitted', 'Your report has been recorded. Thank you!');
      setShowForm(false);
      setForm({ species: '', description: '', address: '', latitude: null, longitude: null });
      setImageUri(null);
      loadReports();
    } catch (err) {
      Alert.alert('Error', err.message);
    } finally { setLoading(false); }
  };

  return (
    <ScrollView style={{ flex: 1, backgroundColor: theme.background }} contentContainerStyle={styles.container}>
      <Text style={[styles.title, { color: theme.text }]}>📍 Street Animal Reports</Text>
      <Text style={[styles.subtitle, { color: theme.textSecondary }]}>Report stray/injured animals in your area</Text>

      <Button title={showForm ? '✕ Cancel' : '+ New Report'} onPress={() => setShowForm(s => !s)} variant={showForm ? 'secondary' : 'primary'} style={{ marginBottom: 16 }} />

      {showForm && (
        <Card>
          <Text style={[styles.formTitle, { color: theme.text }]}>New Report</Text>
          <Input label="Species" placeholder="e.g. Dog, Cat, Bird" value={form.species} onChangeText={v => setForm(f => ({ ...f, species: v }))} />
          <Input label="Description" placeholder="Describe the animal's condition" value={form.description} onChangeText={v => setForm(f => ({ ...f, description: v }))} multiline numberOfLines={3} />
          <Input label="Address" placeholder="Auto-filled from GPS" value={form.address} onChangeText={v => setForm(f => ({ ...f, address: v }))} />
          <Button title="📍 Get My Location" onPress={getLocation} variant="secondary" style={{ marginBottom: 10 }} />
          <Button title={imageUri ? '📷 Change Photo' : '📷 Take Photo'} onPress={pickImage} variant="secondary" style={{ marginBottom: 10 }} />
          {imageUri && <Text style={[styles.photoNote, { color: theme.primary }]}>✅ Photo attached</Text>}
          <Button title="Submit Report" onPress={submit} loading={loading} size="lg" />
        </Card>
      )}

      <Text style={[styles.sectionTitle, { color: theme.text }]}>Recent Reports</Text>
      {fetching ? <ActivityIndicator color={theme.primary} style={{ marginTop: 20 }} /> : (
        reports.map(r => (
          <Card key={r.id} style={styles.reportCard}>
            <View style={styles.reportRow}>
              <View style={{ flex: 1 }}>
                <Text style={[styles.reportNum, { color: theme.text }]}>🐾 {r.report_number}</Text>
                <Text style={[styles.reportSpecies, { color: theme.textSecondary }]}>{r.species} — {r.description?.slice(0, 60)}...</Text>
                {r.address && <Text style={[styles.reportAddr, { color: theme.textSecondary }]}>📍 {r.address}</Text>}
              </View>
              <Badge status={r.status} />
            </View>
          </Card>
        ))
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { padding: 20, paddingTop: 60, paddingBottom: 40 },
  title: { fontSize: 24, fontWeight: '800', marginBottom: 6 },
  subtitle: { fontSize: 13, lineHeight: 20, marginBottom: 20 },
  formTitle: { fontSize: 16, fontWeight: '700', marginBottom: 16 },
  photoNote: { fontSize: 13, marginBottom: 10, fontWeight: '600' },
  sectionTitle: { fontSize: 17, fontWeight: '700', marginTop: 16, marginBottom: 12 },
  reportCard: { marginBottom: 8 },
  reportRow: { flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', gap: 10 },
  reportNum: { fontSize: 14, fontWeight: '700', marginBottom: 3 },
  reportSpecies: { fontSize: 12, lineHeight: 18 },
  reportAddr: { fontSize: 11, marginTop: 4 },
});
