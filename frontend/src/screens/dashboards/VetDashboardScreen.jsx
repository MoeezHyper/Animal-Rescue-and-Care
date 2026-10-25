import React, { useCallback, useState } from 'react';
import { View, Text, StyleSheet, ScrollView, TouchableOpacity, RefreshControl, Alert } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { useTheme } from '../../context/ThemeContext';
import { useAuth } from '../../context/AuthContext';
import { appointmentApi, vetApi } from '../../api/index';
import { Card } from '../../components/Card';
import { Badge } from '../../components/Badge';
import { Button } from '../../components/Button';
import { formatDate, formatTime, isSameLocalDay, hasStarted, relativeLabel } from '../../utils/appointmentFormat';

export default function VetDashboardScreen({ navigation }) {
  const { theme } = useTheme();
  const { user } = useAuth();
  const [upcoming, setUpcoming] = useState([]);
  const [completedCount, setCompletedCount] = useState(0);
  const [setup, setSetup] = useState({ profile: true, hours: true });
  const [refreshing, setRefreshing] = useState(false);
  const [busyId, setBusyId] = useState(null);
  const [error, setError] = useState(null);

  const load = useCallback(async () => {
    setError(null);
    const [up, hist, prof, avail] = await Promise.allSettled([
      appointmentApi.getAll({ scope: 'upcoming' }),
      appointmentApi.getHistory(),
      vetApi.getMyProfile(),
      vetApi.getMyAvailability(),
    ]);
    if (up.status === 'fulfilled') setUpcoming(up.value.data.appointments || []);
    else setError(up.reason?.message);
    if (hist.status === 'fulfilled') setCompletedCount((hist.value.data.history || []).length);
    setSetup({
      profile: prof.status !== 'fulfilled' || Boolean(prof.value.data.profile?.created_at),
      hours: avail.status !== 'fulfilled' || (avail.value.data.availability || []).length > 0,
    });
  }, []);

  useFocusEffect(useCallback(() => { load(); }, [load]));
  const onRefresh = async () => { setRefreshing(true); await load(); setRefreshing(false); };

  const todayAppts = upcoming.filter((a) => isSameLocalDay(a.appointment_date));
  const laterAppts = upcoming.filter((a) => !isSameLocalDay(a.appointment_date) && !hasStarted(a));
  const overdue = upcoming.filter((a) => hasStarted(a) && !isSameLocalDay(a.appointment_date));
  const pendingCount = upcoming.filter((a) => a.status === 'pending').length;

  const openDetail = (a, extra = {}) => navigation.navigate('AppointmentDetail', { appointmentId: a.id, appointment: a, ...extra });

  const setStatus = async (a, status) => {
    setBusyId(a.id);
    try {
      await appointmentApi.update(a.id, { status });
      await load();
    } catch (e) {
      Alert.alert('Error', e.message);
    } finally {
      setBusyId(null);
    }
  };

  const confirmCancel = (a) => Alert.alert('Cancel appointment?', `${a.pets?.name || 'Pet'} · ${formatDate(a.appointment_date)} ${formatTime(a.appointment_date)}`, [
    { text: 'No', style: 'cancel' },
    { text: 'Yes, cancel', style: 'destructive', onPress: () => setStatus(a, 'cancelled') },
  ]);

  const ApptCard = ({ a, showDate, today }) => (
    <TouchableOpacity activeOpacity={0.85} onPress={() => openDetail(a)}>
      <Card style={styles.apptCard}>
        <View style={styles.apptTop}>
          <View style={{ flex: 1 }}>
            <Text style={[styles.apptTime, { color: theme.accent }]}>
              {showDate ? `${formatDate(a.appointment_date)} · ` : ''}{formatTime(a.appointment_date)}
            </Text>
            {!showDate && <Text style={[styles.apptDate, { color: theme.textSecondary }]}>{relativeLabel(a.appointment_date)}</Text>}
          </View>
          <Badge status={a.status} />
        </View>
        <Text style={[styles.apptPet, { color: theme.text }]}>🐾 {a.pets?.name}{a.pets?.species ? ` (${a.pets.species})` : ''} — {a.reason}</Text>
        <Text style={[styles.apptDate, { color: theme.textSecondary }]}>👤 {a.owner?.name || 'Owner'}</Text>
        <View style={styles.actions}>
          {a.status === 'pending' && (
            <Button title="✓ Confirm" size="sm" style={{ flex: 1 }} loading={busyId === a.id} onPress={() => setStatus(a, 'confirmed')} />
          )}
          {today && (
            <Button title="🩺 Complete" size="sm" variant="accent" style={{ flex: 1 }} onPress={() => openDetail(a, { openConsultation: true })} />
          )}
          <Button title="Cancel" size="sm" variant="secondary" style={{ flex: 1 }} disabled={busyId === a.id} onPress={() => confirmCancel(a)} />
        </View>
      </Card>
    </TouchableOpacity>
  );

  return (
    <ScrollView style={{ flex: 1, backgroundColor: theme.background }} contentContainerStyle={styles.container}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={theme.primary} />}>
      <View style={styles.header}>
        <View>
          <Text style={[styles.role, { color: theme.accent }]}>🩺 Veterinarian</Text>
          <Text style={[styles.name, { color: theme.text }]}>Dr. {user?.user_metadata?.full_name || user?.user_metadata?.name || user?.name}</Text>
        </View>
      </View>

      {(!setup.profile || !setup.hours) && (
        <Card style={[styles.setupCard, { borderLeftColor: theme.warning }]}>
          <Text style={[styles.setupTitle, { color: theme.text }]}>⚠️ Finish setting up</Text>
          <Text style={[styles.setupText, { color: theme.textSecondary }]}>
            {!setup.hours ? 'Add your weekly hours so pet owners can book you. ' : ''}
            {!setup.profile ? 'Complete your profile (clinic, fee, specialization).' : ''}
          </Text>
        </Card>
      )}

      <View style={styles.statsRow}>
        <Card style={styles.statCard}>
          <Text style={styles.statEmoji}>📅</Text>
          <Text style={[styles.statNum, { color: theme.text }]}>{todayAppts.length}</Text>
          <Text style={[styles.statLabel, { color: theme.textSecondary }]}>Today</Text>
        </Card>
        <Card style={styles.statCard}>
          <Text style={styles.statEmoji}>📋</Text>
          <Text style={[styles.statNum, { color: theme.text }]}>{pendingCount}</Text>
          <Text style={[styles.statLabel, { color: theme.textSecondary }]}>To confirm</Text>
        </Card>
        <Card style={styles.statCard}>
          <Text style={styles.statEmoji}>✅</Text>
          <Text style={[styles.statNum, { color: theme.text }]}>{completedCount}</Text>
          <Text style={[styles.statLabel, { color: theme.textSecondary }]}>Completed</Text>
        </Card>
      </View>

      <View style={styles.quickRow}>
        {[
          { emoji: '🕒', label: 'My Hours', screen: 'VetAvailability' },
          { emoji: '👤', label: 'My Profile', screen: 'VetProfileEdit' },
          { emoji: '🗓️', label: 'All Appointments', screen: 'Appointments' },
          { emoji: '📚', label: 'Consultations', screen: 'ConsultationHistory' },
        ].map((q) => (
          <TouchableOpacity key={q.screen} style={[styles.quick, { backgroundColor: theme.card, borderColor: theme.border }]} onPress={() => navigation.navigate(q.screen)}>
            <Text style={styles.quickEmoji}>{q.emoji}</Text>
            <Text style={[styles.quickLabel, { color: theme.text }]}>{q.label}</Text>
          </TouchableOpacity>
        ))}
      </View>

      {!!error && <Text style={[styles.empty, { color: theme.error }]}>{error}</Text>}

      {overdue.length > 0 && (
        <>
          <Text style={[styles.section, { color: theme.text }]}>⏰ Needs follow-up ({overdue.length})</Text>
          {overdue.map((a) => <ApptCard key={a.id} a={a} showDate today />)}
        </>
      )}

      <Text style={[styles.section, { color: theme.text }]}>📅 Today's Appointments</Text>
      {todayAppts.length === 0 ? (
        <Text style={[styles.empty, { color: theme.textSecondary }]}>No appointments today 🎉</Text>
      ) : todayAppts.map((a) => <ApptCard key={a.id} a={a} today />)}

      <Text style={[styles.section, { color: theme.text }]}>🗓️ Upcoming</Text>
      {laterAppts.length === 0 ? (
        <Text style={[styles.empty, { color: theme.textSecondary }]}>No upcoming appointments</Text>
      ) : laterAppts.slice(0, 10).map((a) => <ApptCard key={a.id} a={a} showDate />)}
      {laterAppts.length > 10 && (
        <Button title={`View all (${laterAppts.length})`} variant="ghost" onPress={() => navigation.navigate('Appointments')} />
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { padding: 20, paddingTop: 60, paddingBottom: 40 },
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 20 },
  role: { fontSize: 13, fontWeight: '700' },
  name: { fontSize: 22, fontWeight: '800' },
  setupCard: { borderLeftWidth: 4, marginBottom: 12 },
  setupTitle: { fontSize: 15, fontWeight: '700' },
  setupText: { fontSize: 13, marginTop: 4, lineHeight: 18 },
  statsRow: { flexDirection: 'row', gap: 10, marginBottom: 12 },
  statCard: { flex: 1, alignItems: 'center', paddingVertical: 16 },
  statEmoji: { fontSize: 22, marginBottom: 4 },
  statNum: { fontSize: 20, fontWeight: '800' },
  statLabel: { fontSize: 11, marginTop: 2 },
  quickRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginBottom: 8 },
  quick: { width: '47%', flexGrow: 1, borderWidth: 1, borderRadius: 14, paddingVertical: 14, alignItems: 'center' },
  quickEmoji: { fontSize: 24 },
  quickLabel: { fontSize: 13, fontWeight: '700', marginTop: 4 },
  section: { fontSize: 17, fontWeight: '700', marginBottom: 8, marginTop: 16 },
  apptCard: { marginBottom: 8 },
  apptTop: { flexDirection: 'row', alignItems: 'flex-start', marginBottom: 4 },
  apptTime: { fontSize: 14, fontWeight: '700' },
  apptPet: { fontSize: 14, fontWeight: '600' },
  apptDate: { fontSize: 12, marginTop: 2 },
  actions: { flexDirection: 'row', gap: 8, marginTop: 10 },
  empty: { textAlign: 'center', fontSize: 14, marginVertical: 12 },
});
