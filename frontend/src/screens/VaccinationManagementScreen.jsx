import React, { useState, useEffect } from 'react';
import { View, Text, StyleSheet, ScrollView, TouchableOpacity, Alert, ActivityIndicator } from 'react-native';

import { useTheme } from '../context/ThemeContext';
import { vaccinationApi } from '../api/index';
import { Card } from '../components/Card';
import { Button } from '../components/Button';
import { Input } from '../components/Input';
import { Badge } from '../components/Badge';
import { PetPicker } from '../components/PetPicker';
import {
  getCachedVaccinations,
  setCachedVaccinations,
  invalidateVaccinationsCache,
} from '../utils/petHealthCache';


export default function VaccinationManagementScreen({ navigation }) {
  const { theme } = useTheme();
  const [vaccinations, setVaccinations] = useState([]);
  const [upcoming, setUpcoming] = useState([]);
  const [showForm, setShowForm] = useState(false);
  const [loading, setLoading] = useState(false);
  const [fetchLoading, setFetchLoading] = useState(true);
  const [form, setForm] = useState({ pet_id: '', vaccine_name: '', administered_date: '', next_due_date: '', batch_number: '', notes: '' });


  useEffect(() => { loadData(); }, []);

  const loadData = async ({ forceRefresh = false } = {}) => {
    // ── 1. Try cache first ────────────────────────────────────────────
    if (!forceRefresh) {
      const cached = await getCachedVaccinations();
      if (cached !== null) {
        setUpcoming(cached);
        setFetchLoading(false);
        return;
      }
    }

    // ── 2. Cache miss / force — fetch from backend ────────────────────
    try {
      const res = await vaccinationApi.getUpcoming();
      const fresh = res.data.vaccinations || [];
      setUpcoming(fresh);
      setCachedVaccinations(fresh);
    } catch (e) {}
    setFetchLoading(false);
  };


  const submit = async () => {
    if (!form.pet_id || !form.vaccine_name || !form.administered_date) return Alert.alert('Missing Info', 'Please select a pet and fill in the vaccine name and date.');
    setLoading(true);
    try {
      await vaccinationApi.add(form);
      Alert.alert('\u2705 Saved', 'Vaccination record added!');
      setShowForm(false);
      // Invalidate cache then reload fresh
      await invalidateVaccinationsCache();
      loadData({ forceRefresh: true });
    } catch (err) { Alert.alert('Error', err.message); }
    finally { setLoading(false); }
  };


  return (
    <ScrollView style={{ flex: 1, backgroundColor: theme.background }} contentContainerStyle={styles.container}>
      <TouchableOpacity onPress={() => navigation.goBack()}><Text style={[styles.back, { color: theme.primary }]}>← Back</Text></TouchableOpacity>
      <Text style={[styles.title, { color: theme.text }]}>💉 Vaccination Records</Text>

      <Button title={showForm ? '✕ Cancel' : '+ Add Vaccination'} onPress={() => setShowForm(s => !s)} variant={showForm ? 'secondary' : 'primary'} style={{ marginBottom: 16 }} />

      {showForm && (
        <Card>
          <Text style={[styles.formTitle, { color: theme.text }]}>New Vaccination</Text>
          <PetPicker value={form.pet_id} onChange={id => setForm(f => ({ ...f, pet_id: id }))} />
          <Input label="Vaccine Name" placeholder="e.g. Rabies, DHPP" value={form.vaccine_name} onChangeText={v => setForm(f => ({ ...f, vaccine_name: v }))} />
          <Input label="Administered Date" placeholder="2026-03-20" value={form.administered_date} onChangeText={v => setForm(f => ({ ...f, administered_date: v }))} />
          <Input label="Next Due Date" placeholder="2027-03-20" value={form.next_due_date} onChangeText={v => setForm(f => ({ ...f, next_due_date: v }))} />
          <Input label="Batch Number (optional)" placeholder="Batch #" value={form.batch_number} onChangeText={v => setForm(f => ({ ...f, batch_number: v }))} />
          <Input label="Notes" placeholder="Any notes" value={form.notes} onChangeText={v => setForm(f => ({ ...f, notes: v }))} multiline numberOfLines={2} />
          <Button title="Save Record" onPress={submit} loading={loading} size="lg" />
        </Card>
      )}

      <Text style={[styles.sectionTitle, { color: theme.warning || theme.error }]}>⏰ Upcoming Due Dates</Text>

      {fetchLoading ? (
        <View style={styles.loadingContainer}>
          <ActivityIndicator size="large" color={theme.primary} />
          <Text style={[styles.loadingText, { color: theme.textSecondary }]}>
            Loading vaccinations...
          </Text>
        </View>
      ) : upcoming.length === 0 ? (
        <Card style={styles.emptyCard}><Text style={[styles.emptyText, { color: theme.textSecondary }]}>🎉 No upcoming vaccinations</Text></Card>
      ) : upcoming.map(v => (
        <Card key={v.id} style={[styles.vaccCard, { borderLeftColor: theme.warning, borderLeftWidth: 4 }]}>
          <Text style={[styles.vaccName, { color: theme.text }]}>{v.vaccine_name}</Text>
          <Text style={[styles.vaccPet, { color: theme.textSecondary }]}>Pet: {v.pets?.name}</Text>
          <Text style={[styles.vaccDue, { color: theme.warning }]}>Due: {v.next_due_date}</Text>
        </Card>
      ))}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { padding: 20, paddingTop: 60, paddingBottom: 40 },
  back: { fontSize: 15, fontWeight: '600', marginBottom: 12 },
  title: { fontSize: 24, fontWeight: '800', marginBottom: 20 },
  formTitle: { fontSize: 16, fontWeight: '700', marginBottom: 16 },
  sectionTitle: { fontSize: 17, fontWeight: '700', marginTop: 16, marginBottom: 12 },
  loadingContainer: { alignItems: 'center', paddingVertical: 40, gap: 12 },
  loadingText: { fontSize: 13, fontWeight: '600' },
  emptyCard: { alignItems: 'center', padding: 20 },
  emptyText: { fontSize: 14 },
  vaccCard: { marginBottom: 8, paddingLeft: 16 },
  vaccName: { fontSize: 15, fontWeight: '700' },
  vaccPet: { fontSize: 12, marginTop: 2 },
  vaccDue: { fontSize: 13, fontWeight: '700', marginTop: 4 },
});
