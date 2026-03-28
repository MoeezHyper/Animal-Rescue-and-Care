import React, { useState, useEffect } from 'react';
import { View, Text, StyleSheet, ScrollView, TouchableOpacity, Alert, ActivityIndicator } from 'react-native';
import { useTheme } from '../context/ThemeContext';
import { appointmentApi } from '../api/index';
import { Card } from '../components/Card';
import { Button } from '../components/Button';
import { Input } from '../components/Input';
import { Badge } from '../components/Badge';

export default function VetAppointmentsScreen({ navigation }) {
  const { theme } = useTheme();
  const [appointments, setAppointments] = useState([]);
  const [vets, setVets] = useState([]);
  const [showForm, setShowForm] = useState(false);
  const [loading, setLoading] = useState(false);
  const [fetching, setFetching] = useState(true);
  const [form, setForm] = useState({ pet_id: '', vet_id: '', appointment_date: '', reason: '' });

  useEffect(() => { load(); }, []);

  const load = async () => {
    setFetching(true);
    try {
      const [apptRes, vetRes] = await Promise.all([appointmentApi.getAll(), appointmentApi.getVets()]);
      setAppointments(apptRes.data.appointments || []);
      setVets(vetRes.data.vets || []);
    } catch (e) {} finally { setFetching(false); }
  };

  const book = async () => {
    if (!form.vet_id || !form.appointment_date || !form.reason) return Alert.alert('Missing Info', 'Please fill all required fields.');
    setLoading(true);
    try {
      await appointmentApi.create(form);
      Alert.alert('✅ Booked', 'Your appointment has been booked successfully!');
      setShowForm(false);
      load();
    } catch (err) {
      Alert.alert('Error', err.message);
    } finally { setLoading(false); }
  };

  return (
    <ScrollView style={{ flex: 1, backgroundColor: theme.background }} contentContainerStyle={styles.container}>
      <TouchableOpacity onPress={() => navigation.goBack()}><Text style={[styles.back, { color: theme.primary }]}>← Back</Text></TouchableOpacity>
      <Text style={[styles.title, { color: theme.text }]}>🩺 Vet Appointments</Text>

      <Button title={showForm ? '✕ Cancel' : '+ Book Appointment'} onPress={() => setShowForm(s => !s)} variant={showForm ? 'secondary' : 'primary'} style={{ marginBottom: 16 }} />

      {showForm && (
        <Card>
          <Text style={[styles.formTitle, { color: theme.text }]}>New Appointment</Text>
          <Input label="Pet ID" placeholder="Enter your pet's ID" value={form.pet_id} onChangeText={v => setForm(f => ({ ...f, pet_id: v }))} />
          <Text style={[styles.label, { color: theme.textSecondary }]}>Select Vet</Text>
          <View style={styles.vetList}>
            {vets.map(v => (
              <TouchableOpacity key={v.id} onPress={() => setForm(f => ({ ...f, vet_id: v.id }))}
                style={[styles.vetBtn, { borderColor: form.vet_id === v.id ? theme.primary : theme.border, backgroundColor: form.vet_id === v.id ? theme.primaryLight : theme.surface }]}>
                <Text style={[styles.vetName, { color: theme.text }]}>🩺 Dr. {v.name}</Text>
              </TouchableOpacity>
            ))}
            {vets.length === 0 && <Text style={[styles.noVet, { color: theme.textSecondary }]}>No vets registered yet</Text>}
          </View>
          <Input label="Date & Time" placeholder="2026-03-30T10:00:00" value={form.appointment_date} onChangeText={v => setForm(f => ({ ...f, appointment_date: v }))} />
          <Input label="Reason for Visit" placeholder="e.g. Annual check-up, vaccination" value={form.reason} onChangeText={v => setForm(f => ({ ...f, reason: v }))} multiline numberOfLines={2} />
          <Button title="Book Appointment" onPress={book} loading={loading} size="lg" />
        </Card>
      )}

      <Text style={[styles.sectionTitle, { color: theme.text }]}>My Appointments</Text>
      {fetching ? <ActivityIndicator color={theme.primary} /> : (
        appointments.length === 0 ? <Text style={[styles.empty, { color: theme.textSecondary }]}>No appointments yet</Text> :
        appointments.map(a => (
          <Card key={a.id} style={styles.apptCard}>
            <View style={{ flex: 1 }}>
              <Text style={[styles.apptDate, { color: theme.accent }]}>{new Date(a.appointment_date).toLocaleString()}</Text>
              <Text style={[styles.apptReason, { color: theme.text }]}>{a.reason}</Text>
              <Text style={[styles.apptNote, { color: theme.textSecondary }]}>Pet ID: {a.pet_id?.slice(0, 8)}...</Text>
            </View>
            <Badge status={a.status} />
          </Card>
        ))
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { padding: 20, paddingTop: 60, paddingBottom: 40 },
  back: { fontSize: 15, fontWeight: '600', marginBottom: 12 },
  title: { fontSize: 24, fontWeight: '800', marginBottom: 20 },
  formTitle: { fontSize: 16, fontWeight: '700', marginBottom: 16 },
  label: { fontSize: 13, fontWeight: '600', marginBottom: 8 },
  vetList: { gap: 8, marginBottom: 14 },
  vetBtn: { padding: 12, borderRadius: 12, borderWidth: 1.5 },
  vetName: { fontSize: 14, fontWeight: '600' },
  noVet: { fontSize: 13, fontStyle: 'italic' },
  sectionTitle: { fontSize: 17, fontWeight: '700', marginTop: 16, marginBottom: 12 },
  empty: { textAlign: 'center', fontSize: 14, marginTop: 20 },
  apptCard: { flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', marginBottom: 8 },
  apptDate: { fontSize: 13, fontWeight: '700', marginBottom: 4 },
  apptReason: { fontSize: 14, fontWeight: '600' },
  apptNote: { fontSize: 12, marginTop: 2 },
});
