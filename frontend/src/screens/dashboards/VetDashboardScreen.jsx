import React, { useEffect, useRef, useState } from 'react';
import { View, Text, StyleSheet, Alert } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useTheme } from '../../context/ThemeContext';
import { useAuth } from '../../context/AuthContext';
import { appointmentApi, vetApi } from '../../api/index';
import { formatDate, formatTime, isSameLocalDay, hasStarted, relativeLabel } from '../../utils/appointmentFormat';
import { getErrorMessage } from '../../api/axiosClient';
import {
  Screen,
  Card,
  Badge,
  Button,
  Avatar,
  StatCard,
  SectionTitle,
  ErrorState,
  Skeleton,
  useToast,
} from '../../ui';
import { DashboardHero, PressableArea, QuickActionTile, greetingFor } from './DashboardKit';
import { NotificationBell } from '../../components/NotificationBell';
import { invalidateAppointmentQueries, qk, TTL } from '../../utils/queryKeys';
import { useCachedQuery } from '../../hooks/useCachedQuery';
import { useStaleErrorToast } from '../../hooks/useStaleErrorToast';
import { possessive } from '../ai/checks';
import { withDr } from "../../utils/vetName";

const EMPTY_LIST = [];
const SETUP_DONE = { profile: true, hours: true };

// "My schedule" opens the Schedule tab (its own stack), not a copy in Home.
const QUICK = [
  { icon: 'time-outline', tone: 'sky', label: 'My hours', caption: 'Weekly schedule', screen: 'VetAvailability' },
  { icon: 'person-outline', tone: 'mint', label: 'Clinic profile', caption: 'Clinic and fee', screen: 'VetProfileEdit' },
  { icon: 'calendar-outline', tone: 'lavender', label: 'My schedule', caption: 'Every booking', screen: 'AppointmentsTab' },
  { icon: 'library-outline', tone: 'peach', label: 'Consultations', caption: 'Finished visits', screen: 'ConsultationHistory' },
];

export default function VetDashboardScreen({ navigation }) {
  const { theme, type, radius } = useTheme();
  const toast = useToast();
  const { user } = useAuth();
  const [refreshing, setRefreshing] = useState(false);
  const [busyId, setBusyId] = useState(null);
  const mountedRef = useRef(true);
  const busyRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  // Same cache entries as the Appointments and Consultations screens: shown
  // instantly, refetched on focus when stale and after every booking change
  // (invalidateAppointmentQueries) or profile / hours edit (invalidateVetQueries).
  const upcomingQ = useCachedQuery(
    qk.appointments('upcoming'),
    () => appointmentApi.getAll({ scope: 'upcoming' }).then((res) => res?.data?.appointments || []),
    { ttl: TTL.appointments },
  );
  const historyQ = useCachedQuery(
    qk.appointmentHistory(),
    () => appointmentApi.getHistory().then((res) => res?.data?.history || []),
    { ttl: TTL.appointments },
  );
  // "Finish setting up" card. A failed check counts as done (no false nag).
  const setupQ = useCachedQuery(
    qk.vetSetup(),
    async () => {
      const [prof, avail] = await Promise.allSettled([vetApi.getMyProfile(), vetApi.getMyAvailability()]);
      return {
        profile: prof.status !== 'fulfilled' || Boolean(prof.value?.data?.profile?.created_at),
        hours: avail.status !== 'fulfilled' || (avail.value?.data?.availability || []).length > 0,
      };
    },
    { ttl: TTL.vetSetup },
  );

  const upcoming = upcomingQ.data || EMPTY_LIST;
  const completedCount = (historyQ.data || EMPTY_LIST).length;
  const setup = setupQ.data || SETUP_DONE;
  // UI only (skeletons + count-up on real numbers): the lists answered once.
  const settled = (q) => q.hasData || !!q.error;
  const loaded = settled(upcomingQ) && settled(historyQ);
  // Only the upcoming list decides the banner; with cached appointments on
  // screen a failed refresh toasts once instead.
  const error = upcomingQ.error && !upcomingQ.hasData
    ? getErrorMessage(upcomingQ.error, "Couldn't load your appointments.")
    : null;
  useStaleErrorToast(upcomingQ.error, upcomingQ.hasData);

  const reload = () => Promise.all([upcomingQ.refetch(), historyQ.refetch(), setupQ.refetch()]);

  const onRefresh = async () => {
    if (refreshing) return;
    setRefreshing(true);
    try {
      await reload();
    } finally {
      if (mountedRef.current) setRefreshing(false);
    }
  };

  const todayAppts = upcoming.filter((a) => isSameLocalDay(a.appointment_date));
  const laterAppts = upcoming.filter((a) => !isSameLocalDay(a.appointment_date) && !hasStarted(a));
  const overdue = upcoming.filter((a) => hasStarted(a) && !isSameLocalDay(a.appointment_date));
  const pendingCount = upcoming.filter((a) => a.status === 'pending').length;

  const openDetail = (a, extra = {}) => navigation.navigate('AppointmentDetail', { appointmentId: a.id, appointment: a, ...extra });

  const setStatus = async (a, status) => {
    if (busyRef.current) return; // one status change at a time (no double taps)
    busyRef.current = true;
    setBusyId(a.id);
    try {
      await appointmentApi.update(a.id, { status });
      invalidateAppointmentQueries();
      await Promise.all([upcomingQ.refetch(), historyQ.refetch()]);
      if (mountedRef.current) {
        if (status === 'confirmed') toast.success(`${possessive(a.pets?.name)} visit confirmed`);
        else if (status === 'cancelled') toast.success('Visit cancelled');
      }
    } catch (e) {
      Alert.alert("Couldn't update the visit", getErrorMessage(e, 'Please try again.'));
    } finally {
      busyRef.current = false;
      if (mountedRef.current) setBusyId(null);
    }
  };

  const confirmCancel = (a) => Alert.alert(`Cancel ${possessive(a.pets?.name)} visit?`, `${formatDate(a.appointment_date)} · ${formatTime(a.appointment_date)}`, [
    { text: 'Keep it', style: 'cancel' },
    { text: 'Cancel visit', style: 'destructive', onPress: () => setStatus(a, 'cancelled') },
  ]);

  // Plain render function (not a component declared inside render, which would
  // remount every card on each state change).
  const renderAppt = (a, i, { showDate = false, today = false, late = false } = {}) => {
    const tone = late ? theme.pastel.butter : theme.pastel.sky;
    return (
      <Card key={a.id} index={i}>
        <PressableArea
          onPress={() => openDetail(a)}
          accessibilityLabel={`Open ${possessive(a.pets?.name)} visit at ${formatTime(a.appointment_date)}`}
        >
          <View style={styles.apptTop}>
            <View style={[styles.timeBox, { backgroundColor: tone.bg, borderRadius: radius.md }]}>
              <Ionicons name={late ? 'alarm-outline' : 'time-outline'} size={14} color={tone.fg} />
              <Text style={[type.smallStrong, { color: tone.fg }]} numberOfLines={1}>
                {formatTime(a.appointment_date)}{' '}
              </Text>
            </View>
            <Text style={[type.caption, styles.flex, { color: theme.textSecondary }]} numberOfLines={1}>
              {showDate ? formatDate(a.appointment_date) : relativeLabel(a.appointment_date)}
            </Text>
            <Badge inRow status={a.status} label={a.status === 'pending' ? 'REQUESTED' : undefined} size="sm" />
          </View>
          <View style={styles.petRow}>
            <Avatar name={a.pets?.name} species={a.pets?.species} size={42} />
            <View style={styles.flex}>
              <Text style={[type.title, { color: theme.text }]} numberOfLines={1}>
                {a.pets?.name}{a.pets?.species ? ` (${a.pets.species})` : ''}
              </Text>
              <Text style={[type.small, { color: theme.textSecondary }]} numberOfLines={2}>
                {a.reason}
              </Text>
            </View>
          </View>
          <View style={styles.ownerRow}>
            <Ionicons name="person-circle-outline" size={15} color={theme.textMuted} />
            <Text style={[type.caption, styles.flex, { color: theme.textSecondary }]} numberOfLines={1}>
              {a.owner?.name || 'Owner'}
            </Text>
          </View>
        </PressableArea>
        <View style={styles.actions}>
          {a.status === 'pending' && (
            <Button title="Confirm" icon="checkmark" size="sm" style={styles.actionBtn} loading={busyId === a.id} onPress={() => setStatus(a, 'confirmed')} />
          )}
          {today && (
            <Button title="Complete" icon="medkit-outline" size="sm" variant="accent" style={styles.actionBtn} onPress={() => openDetail(a, { openConsultation: true })} />
          )}
          <Button title="Cancel" size="sm" variant="secondary" style={styles.actionBtn} disabled={busyId === a.id} onPress={() => confirmCancel(a)} />
        </View>
      </Card>
    );
  };

  const name = user?.user_metadata?.full_name || user?.user_metadata?.name || user?.name;
  const greeting = greetingFor();
  const butter = theme.pastel.butter;

  return (
    <Screen refreshing={refreshing} onRefresh={onRefresh} pattern>
      <DashboardHero
        celebrate="home"
        kicker={`${greeting.text} ${greeting.emoji}`}
        title={withDr(name || '')}
        subtitle="Here's your clinic at a glance."
        mascot="paw"
        badge={{ icon: 'medkit', label: 'Veterinarian' }}
        action={<NotificationBell />}
      />

      {(!setup.profile || !setup.hours) && (
        <Card tint="butter" index={0}>
          <View style={styles.setupRow}>
            <View style={[styles.setupIcon, { backgroundColor: theme.surface, borderRadius: radius.md }]}>
              <Ionicons name="construct-outline" size={20} color={butter.fg} />
            </View>
            <View style={styles.flex}>
              <Text style={[type.title, { color: butter.fg }]}>Finish setting up</Text>
              <Text style={[type.small, { color: theme.text, marginTop: 2 }]}>
                {!setup.hours ? 'Add your weekly hours so pet owners can book you. ' : ''}
                {!setup.profile ? 'Complete your clinic profile (clinic, fee, specialization).' : ''}
              </Text>
            </View>
          </View>
          <View style={styles.setupActions}>
            {!setup.hours && (
              <Button title="Add hours" icon="time-outline" size="sm" onPress={() => navigation.navigate('VetAvailability')} />
            )}
            {!setup.profile && (
              <Button title="Complete profile" icon="person-outline" size="sm" variant="secondary" onPress={() => navigation.navigate('VetProfileEdit')} />
            )}
          </View>
        </Card>
      )}

      {loaded ? (
        <View style={styles.statsRow}>
          <StatCard value={todayAppts.length} label="Today" icon="calendar" tone="sky" countUp index={0} />
          <StatCard value={pendingCount} label="To confirm" icon="hourglass-outline" tone="butter" countUp index={1} />
          <StatCard value={completedCount} label="Completed" icon="checkmark-done" tone="mint" countUp index={2} />
        </View>
      ) : (
        <View style={styles.statsRow}>
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} height={112} radius={radius.lg} style={styles.statSkeleton} />
          ))}
        </View>
      )}

      <View style={styles.quickGrid}>
        {QUICK.map((q, i) => (
          <QuickActionTile
            key={q.screen}
            layout="row"
            icon={q.icon}
            tone={q.tone}
            label={q.label}
            caption={q.caption}
            index={i}
            onPress={() => navigation.navigate(q.screen)}
            style={styles.quickItem}
          />
        ))}
      </View>

      {!!error && <ErrorState compact message={error} onRetry={onRefresh} retrying={refreshing} />}

      {overdue.length > 0 && (
        <>
          <SectionTitle title={`Still open (${overdue.length})`} icon="alarm-outline" subtitle="Past visits not closed yet" />
          {overdue.map((a, i) => renderAppt(a, i, { showDate: true, today: true, late: true }))}
        </>
      )}

      <SectionTitle title="Today" icon="today-outline" />
      {!loaded ? (
        <Skeleton height={150} radius={radius.lg} style={styles.listSkeleton} />
      ) : todayAppts.length === 0 ? (
        <Card elevated={false}>
          <Text style={[type.small, { color: theme.textSecondary }]} numberOfLines={1}>No visits today. New bookings show up here.</Text>
        </Card>
      ) : todayAppts.map((a, i) => renderAppt(a, i, { today: true }))}

      <SectionTitle title="Upcoming" icon="calendar-outline" />
      {loaded && laterAppts.length === 0 ? (
        <Card elevated={false}>
          <Text style={[type.small, { color: theme.textSecondary }]} numberOfLines={1}>No upcoming visits yet.</Text>
        </Card>
      ) : laterAppts.slice(0, 10).map((a, i) => renderAppt(a, i, { showDate: true }))}
      {laterAppts.length > 10 && (
        <Button
          title={`View all (${laterAppts.length})`}
          variant="ghost"
          iconRight="arrow-forward"
          style={styles.viewAll}
          onPress={() => navigation.navigate('AppointmentsTab')}
        />
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  setupRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  setupActions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 12 },
  setupIcon: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center' },
  statsRow: { flexDirection: 'row', gap: 10, marginBottom: 4 },
  statSkeleton: { flex: 1, marginVertical: 6 },
  listSkeleton: { marginVertical: 6 },
  quickGrid: { flexDirection: 'row', flexWrap: 'wrap', marginHorizontal: -5, marginTop: 4 },
  quickItem: { width: '50%', padding: 5 },
  apptTop: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 12 },
  timeBox: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingVertical: 5, paddingHorizontal: 10 },
  petRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  ownerRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 10 },
  // Wraps instead of squeezing: three buttons (pending + today) don't fit one
  // row on narrow phones, so Cancel drops to its own full-width row there.
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 12 },
  actionBtn: { flexGrow: 1, flexBasis: 104 },
  viewAll: { marginTop: 8 },
});
