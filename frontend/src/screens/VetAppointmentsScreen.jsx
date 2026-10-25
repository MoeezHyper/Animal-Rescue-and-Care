import React, { useCallback, useState } from 'react';
import { View, Text, StyleSheet, ScrollView, TouchableOpacity, Alert, ActivityIndicator, RefreshControl } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { useTheme } from '../context/ThemeContext';
import { useAuth } from '../context/AuthContext';
import { appointmentApi } from '../api/index';
import { Card } from '../components/Card';
import { Button } from '../components/Button';
import { Badge } from '../components/Badge';
import { formatDate, formatTime, relativeLabel, isActive, hasStarted, statusFor } from '../utils/appointmentFormat';
import { syncAppointmentReminders } from '../utils/appointmentReminders';

// "My appointments" — pet owners see their bookings; vets see their schedule.
// Also mounted as the vet's "Schedule" tab, outside HomeStack.
export default function VetAppointmentsScreen({ navigation, route }) {
  const { theme } = useTheme();
  const { role, user } = useAuth();
  const isVet = role === 'vet';
  const inTab = route?.name === 'AppointmentsTab';
  const [tab, setTab] = useState('upcoming');
  const [lists, setLists] = useState({ upcoming: [], past: [] });
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [busyId, setBusyId] = useState(null);
  const [error, setError] = useState(null);

  // Screens live in HomeStack; from the vet tab we navigate into it.
  const go = (screen, params) => (inTab ? navigation.navigate('HomeTab', { screen, params }) : navigation.navigate(screen, params));

  const load = useCallback(async () => {
    setError(null);
    try {
      const [up, past] = await Promise.all([
        appointmentApi.getAll({ scope: 'upcoming' }),
        appointmentApi.getAll({ scope: 'past' }),
      ]);
      const upcoming = up.data.appointments || [];
      setLists({ upcoming, past: past.data.appointments || [] });
      if (role === 'user') syncAppointmentReminders(upcoming, user?.id);
    } catch (e) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  }, [role, user?.id]);

  useFocusEffect(useCallback(() => { load(); }, [load]));

  const onRefresh = async () => { setRefreshing(true); await load(); setRefreshing(false); };

  const changeStatus = (a, status) => {
    const verb = { cancelled: 'Cancel', confirmed: 'Confirm' }[status] || 'Update';
    Alert.alert(`${verb} appointment?`, `${a.pets?.name || 'Pet'} · ${formatDate(a.appointment_date)} ${formatTime(a.appointment_date)}`, [
      { text: 'No', style: 'cancel' },
      {
        text: `Yes, ${verb.toLowerCase()}`,
        style: status === 'cancelled' ? 'destructive' : 'default',
        onPress: async () => {
          setBusyId(a.id);
          try {
            await appointmentApi.update(a.id, { status });
            await load();
          } catch (e) {
            Alert.alert('Error', e.message);
          } finally {
            setBusyId(null);
          }
        },
      },
    ]);
  };

  const list = lists[tab];

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: theme.background }}
      contentContainerStyle={styles.container}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={theme.primary} />}
    >
      {!inTab && (
        <TouchableOpacity onPress={() => navigation.goBack()}><Text style={[styles.back, { color: theme.primary }]}>← Back</Text></TouchableOpacity>
      )}
      <Text style={[styles.title, { color: theme.text }]}>{isVet ? '🗓️ My Schedule' : '🩺 Vet Appointments'}</Text>

      {isVet ? (
        <View style={styles.row}>
          <Button title="🕒 Availability" variant="secondary" size="sm" style={{ flex: 1 }} onPress={() => go('VetAvailability')} />
          <Button title="👤 My Profile" variant="secondary" size="sm" style={{ flex: 1 }} onPress={() => go('VetProfileEdit')} />
        </View>
      ) : (
        <Button title="+ Book Appointment" onPress={() => go('VetList')} style={{ marginBottom: 12 }} />
      )}

      <View style={[styles.tabs, { backgroundColor: theme.surface, borderColor: theme.border }]}>
        {['upcoming', 'past'].map((t) => (
          <TouchableOpacity key={t} onPress={() => setTab(t)} style={[styles.tab, tab === t && { backgroundColor: theme.primary }]}>
            <Text style={[styles.tabText, { color: tab === t ? '#fff' : theme.textSecondary }]}>
              {t === 'upcoming' ? 'Upcoming' : 'Past'} ({lists[t].length})
            </Text>
          </TouchableOpacity>
        ))}
      </View>

      {loading ? <ActivityIndicator color={theme.primary} style={{ marginTop: 20 }} /> : error ? (
        <Text style={[styles.empty, { color: theme.error }]}>{error}</Text>
      ) : list.length === 0 ? (
        <Text style={[styles.empty, { color: theme.textSecondary }]}>
          {tab === 'upcoming' ? (isVet ? 'No upcoming appointments' : 'No upcoming appointments — book one above') : 'No past appointments'}
        </Text>
      ) : list.map((a) => {
        const status = statusFor(a);
        const canOwnerCancel = !isVet && isActive(a) && !hasStarted(a);
        return (
          <TouchableOpacity key={a.id} activeOpacity={0.85} onPress={() => go('AppointmentDetail', { appointmentId: a.id, appointment: a })}>
            <Card style={styles.apptCard}>
              <View style={styles.apptTop}>
                <View style={{ flex: 1 }}>
                  <Text style={[styles.apptDate, { color: theme.accent }]}>
                    {formatDate(a.appointment_date)} · {formatTime(a.appointment_date)}
                  </Text>
                  {tab === 'upcoming' && <Text style={[styles.rel, { color: theme.textSecondary }]}>{relativeLabel(a.appointment_date)}</Text>}
                </View>
                <Badge status={status} label={status === 'missed' ? 'NOT ATTENDED' : undefined} />
              </View>
              <Text style={[styles.apptReason, { color: theme.text }]}>🐾 {a.pets?.name || 'Pet'}{a.pets?.species ? ` (${a.pets.species})` : ''}</Text>
              <Text style={[styles.apptNote, { color: theme.textSecondary }]}>
                {isVet ? `👤 ${a.owner?.name || 'Owner'}` : `🩺 Dr. ${a.vet?.name || '—'}`}
              </Text>
              {!!a.reason && <Text style={[styles.apptNote, { color: theme.textSecondary }]} numberOfLines={2}>📝 {a.reason}</Text>}
              {a.status === 'completed' && !!a.diagnosis && (
                <Text style={[styles.apptNote, { color: theme.text }]} numberOfLines={1}>🩻 {a.diagnosis}</Text>
              )}

              {isVet && a.status === 'pending' && tab === 'upcoming' && (
                <View style={[styles.row, { marginTop: 10, marginBottom: 0 }]}>
                  <Button title="✓ Confirm" size="sm" style={{ flex: 1 }} loading={busyId === a.id} onPress={() => changeStatus(a, 'confirmed')} />
                  <Button title="✕ Decline" size="sm" variant="secondary" style={{ flex: 1 }} disabled={busyId === a.id} onPress={() => changeStatus(a, 'cancelled')} />
                </View>
              )}
              {canOwnerCancel && (
                <View style={[styles.row, { marginTop: 10, marginBottom: 0 }]}>
                  <Button title="🔁 Reschedule" size="sm" variant="secondary" style={{ flex: 1 }}
                    onPress={() => go('BookAppointment', { vetId: a.vet_id, vetName: a.vet?.name, rescheduleId: a.id, petName: a.pets?.name })} />
                  <Button title="Cancel" size="sm" variant="danger" style={{ flex: 1 }} loading={busyId === a.id} onPress={() => changeStatus(a, 'cancelled')} />
                </View>
              )}
            </Card>
          </TouchableOpacity>
        );
      })}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { padding: 20, paddingTop: 60, paddingBottom: 40 },
  back: { fontSize: 15, fontWeight: '600', marginBottom: 12 },
  title: { fontSize: 24, fontWeight: '800', marginBottom: 16 },
  row: { flexDirection: 'row', gap: 10, marginBottom: 12 },
  tabs: { flexDirection: 'row', borderRadius: 12, borderWidth: 1, padding: 4, marginBottom: 12 },
  tab: { flex: 1, paddingVertical: 10, borderRadius: 9, alignItems: 'center' },
  tabText: { fontSize: 14, fontWeight: '700' },
  empty: { textAlign: 'center', fontSize: 14, marginTop: 20 },
  apptCard: { marginBottom: 8 },
  apptTop: { flexDirection: 'row', alignItems: 'flex-start', marginBottom: 6 },
  apptDate: { fontSize: 14, fontWeight: '700' },
  rel: { fontSize: 12, marginTop: 2 },
  apptReason: { fontSize: 15, fontWeight: '600' },
  apptNote: { fontSize: 13, marginTop: 3 },
});
