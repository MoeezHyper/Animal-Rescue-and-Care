import React, { useEffect, useState } from 'react';
import { View, Text, StyleSheet, ScrollView, TouchableOpacity, RefreshControl } from 'react-native';
import { useTheme } from '../../context/ThemeContext';
import { useAuth } from '../../context/AuthContext';
import { appointmentApi } from '../../api/index';
import { Card } from '../../components/Card';
import { Badge } from '../../components/Badge';

export default function VetDashboardScreen({ navigation }) {
  const { theme } = useTheme();
  const { user, logout } = useAuth();
  const [appointments, setAppointments] = useState([]);
  const [refreshing, setRefreshing] = useState(false);

  useEffect(() => { load(); }, []);
  const load = async () => {
    try {
      const res = await appointmentApi.getAll();
      setAppointments(res.data.appointments || []);
    } catch (e) {}
  };
  const onRefresh = async () => { setRefreshing(true); await load(); setRefreshing(false); };

  const today = new Date().toDateString();
  const todayAppts = appointments.filter(a => new Date(a.appointment_date).toDateString() === today);

  return (
    <ScrollView style={{ flex: 1, backgroundColor: theme.background }} contentContainerStyle={styles.container}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}>
      <View style={styles.header}>
        <View>
          <Text style={[styles.role, { color: theme.accent }]}>🩺 Veterinarian</Text>
          <Text style={[styles.name, { color: theme.text }]}>Dr. {user?.name}</Text>
        </View>
        <TouchableOpacity onPress={logout} style={[styles.logoutBtn, { backgroundColor: theme.primaryLight }]}>
          <Text style={[styles.logoutText, { color: theme.primary }]}>Logout</Text>
        </TouchableOpacity>
      </View>

      <View style={styles.statsRow}>
        <Card style={styles.statCard}>
          <Text style={styles.statEmoji}>📅</Text>
          <Text style={[styles.statNum, { color: theme.text }]}>{todayAppts.length}</Text>
          <Text style={[styles.statLabel, { color: theme.textSecondary }]}>Today</Text>
        </Card>
        <Card style={styles.statCard}>
          <Text style={styles.statEmoji}>📋</Text>
          <Text style={[styles.statNum, { color: theme.text }]}>{appointments.filter(a => a.status === 'pending').length}</Text>
          <Text style={[styles.statLabel, { color: theme.textSecondary }]}>Pending</Text>
        </Card>
        <Card style={styles.statCard}>
          <Text style={styles.statEmoji}>✅</Text>
          <Text style={[styles.statNum, { color: theme.text }]}>{appointments.filter(a => a.status === 'completed').length}</Text>
          <Text style={[styles.statLabel, { color: theme.textSecondary }]}>Completed</Text>
        </Card>
      </View>

      <Text style={[styles.section, { color: theme.text }]}>Today's Appointments</Text>
      {todayAppts.length === 0 ? (
        <Text style={[styles.empty, { color: theme.textSecondary }]}>No appointments today 🎉</Text>
      ) : todayAppts.map(a => (
        <Card key={a.id} style={styles.apptCard}>
          <View style={{ flex: 1 }}>
            <Text style={[styles.apptTime, { color: theme.accent }]}>{new Date(a.appointment_date).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</Text>
            <Text style={[styles.apptPet, { color: theme.text }]}>🐾 {a.pets?.name} — {a.reason}</Text>
          </View>
          <Badge status={a.status} />
        </Card>
      ))}

      <Text style={[styles.section, { color: theme.text }]}>All Appointments</Text>
      {appointments.slice(0, 8).map(a => (
        <Card key={a.id} style={styles.apptCard}>
          <View style={{ flex: 1 }}>
            <Text style={[styles.apptPet, { color: theme.text }]}>🐾 {a.pets?.name}</Text>
            <Text style={[styles.apptDate, { color: theme.textSecondary }]}>{new Date(a.appointment_date).toLocaleDateString()}</Text>
          </View>
          <Badge status={a.status} />
        </Card>
      ))}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { padding: 20, paddingTop: 60, paddingBottom: 40 },
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 24 },
  role: { fontSize: 13, fontWeight: '700' },
  name: { fontSize: 22, fontWeight: '800' },
  logoutBtn: { paddingHorizontal: 14, paddingVertical: 8, borderRadius: 10 },
  logoutText: { fontSize: 13, fontWeight: '600' },
  statsRow: { flexDirection: 'row', gap: 10, marginBottom: 20 },
  statCard: { flex: 1, alignItems: 'center', paddingVertical: 16 },
  statEmoji: { fontSize: 22, marginBottom: 4 },
  statNum: { fontSize: 20, fontWeight: '800' },
  statLabel: { fontSize: 11, marginTop: 2 },
  section: { fontSize: 17, fontWeight: '700', marginBottom: 12, marginTop: 12 },
  apptCard: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 },
  apptTime: { fontSize: 13, fontWeight: '700', marginBottom: 2 },
  apptPet: { fontSize: 14, fontWeight: '600' },
  apptDate: { fontSize: 12, marginTop: 2 },
  empty: { textAlign: 'center', fontSize: 14, marginVertical: 20 },
});
