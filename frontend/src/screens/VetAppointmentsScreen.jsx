import React, { useState } from 'react';
import { View, Text, StyleSheet, Alert } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useTheme } from '../context/ThemeContext';
import { useAuth } from '../context/AuthContext';
import { appointmentApi } from '../api/index';
import {
  Screen, ScreenHeader, Card, Button, Badge, SegmentedTabs, StatCard, EmptyState, ErrorState,
  SkeletonList, PawIcon, Mascot, FadeInView, speciesEmoji,
} from '../ui';
import { DAY_SHORT, formatDate, formatTime, relativeLabel, isActive, hasStarted, statusFor } from '../utils/appointmentFormat';
import { syncAppointmentReminders } from '../utils/appointmentReminders';
import { RemindersOffNote } from '../components/RemindersOffNote';
import { errorMessage, useMountedRef } from '../utils/screenHelpers';
import { useCachedQuery } from '../hooks/useCachedQuery';
import { useStaleErrorToast } from '../hooks/useStaleErrorToast';
import { invalidateAppointmentQueries, qk, TTL } from '../utils/queryKeys';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

// Calendar-page tile shown at the left of each appointment card.
function DateTile({ iso, muted }) {
  const { theme, type, radius } = useTheme();
  const d = new Date(iso);
  const valid = !Number.isNaN(d.getTime());
  const p = muted ? { bg: theme.surfaceAlt, fg: theme.textSecondary } : theme.pastel.sky;
  return (
    <View style={[styles.tile, { backgroundColor: p.bg, borderRadius: radius.md }]}>
      <Text style={[type.caption, { color: p.fg }]}>{valid ? MONTHS[d.getMonth()] : '—'}</Text>
      <Text style={[type.h2, { color: p.fg }]}>{valid ? d.getDate() : ''}</Text>
      <Text style={[type.caption, { color: p.fg, opacity: 0.8 }]}>{valid ? DAY_SHORT[d.getDay()] : ''}</Text>
    </View>
  );
}

// Icon + text line inside a card (text gets flex: 1 so Android doesn't clip it).
function MetaLine({ icon, children, color, strong, lines }) {
  const { theme, type } = useTheme();
  return (
    <View style={styles.metaLine}>
      <Ionicons name={icon} size={14} color={theme.textMuted} style={styles.metaIcon} />
      <Text style={[strong ? type.smallStrong : type.small, styles.flex, { color: color || theme.textSecondary }]} numberOfLines={lines}>
        {children}
      </Text>
    </View>
  );
}

// "My appointments" — pet owners see their bookings; vets see their schedule.
// Also mounted as the vet's "Schedule" tab, outside HomeStack.
export default function VetAppointmentsScreen({ navigation, route }) {
  const { theme, type, space } = useTheme();
  const { role, user } = useAuth();
  const isVet = role === 'vet';
  const inTab = route?.name === 'AppointmentsTab';
  const [tab, setTab] = useState('upcoming');
  const [busyId, setBusyId] = useState(null);
  const [refreshing, setRefreshing] = useState(false);
  const mounted = useMountedRef();

  // Screens live in HomeStack; from the vet tab we navigate into it.
  const go = (screen, params) => (inTab ? navigation.navigate('HomeTab', { screen, params }) : navigation.navigate(screen, params));

  // Both lists are cached (short TTL — the other side can change a booking)
  // and refetched after every booking change via invalidateAppointmentQueries.
  const upcomingQ = useCachedQuery(qk.appointments('upcoming'), async () => {
    const res = await appointmentApi.getAll({ scope: 'upcoming' });
    const upcoming = res.data.appointments || [];
    // Any role can book (vets excepted); the sync keeps only the caller's own bookings.
    if (role !== 'vet') syncAppointmentReminders(upcoming, user?.id);
    return upcoming;
  }, { ttl: TTL.appointments });
  const pastQ = useCachedQuery(
    qk.appointments('past'),
    () => appointmentApi.getAll({ scope: 'past' }).then((res) => res.data.appointments || []),
    { ttl: TTL.appointments },
  );
  const lists = { upcoming: upcomingQ.data || [], past: pastQ.data || [] };
  const hasLists = upcomingQ.hasData && pastQ.hasData;
  const loadError = upcomingQ.error || pastQ.error;
  const loading = !hasLists && !loadError;
  // Cached lists stay on screen if a background refresh fails.
  const error = loadError && !hasLists ? errorMessage(loadError, 'Could not load appointments.') : null;
  useStaleErrorToast(loadError, hasLists);

  const reload = () => Promise.all([upcomingQ.refetch(), pastQ.refetch()]);
  const onRefresh = async () => { setRefreshing(true); await reload(); if (mounted.current) setRefreshing(false); };
  const retry = () => { reload(); };

  const changeStatus = (a, status) => {
    if (busyId) return;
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
            invalidateAppointmentQueries();
            await reload();
          } catch (e) {
            Alert.alert('Could not update appointment', errorMessage(e));
          } finally {
            if (mounted.current) setBusyId(null);
          }
        },
      },
    ]);
  };

  const list = lists[tab];
  const pendingCount = lists.upcoming.filter((a) => a.status === 'pending').length;

  const renderCard = (a, i) => {
    const status = statusFor(a);
    const canOwnerCancel = !isVet && isActive(a) && !hasStarted(a);
    const showVetActions = isVet && a.status === 'pending' && tab === 'upcoming';
    const petEmoji = speciesEmoji(a.pets?.species);
    const person = isVet ? (a.owner?.name || 'Former user') : (a.vet?.name ? `Dr. ${a.vet.name}` : 'Former vet');
    return (
      <Card
        key={a.id}
        index={i}
        onPress={() => go('AppointmentDetail', { appointmentId: a.id, appointment: a })}
        accessibilityLabel={`Appointment for ${a.pets?.name || 'pet'} on ${formatDate(a.appointment_date)} at ${formatTime(a.appointment_date)}`}
      >
        <View style={styles.cardRow}>
          <DateTile iso={a.appointment_date} muted={tab === 'past'} />
          <View style={styles.flex}>
            <View style={styles.cardTop}>
              <Text style={[type.title, styles.flex, { color: theme.text }]} numberOfLines={1}>
                {petEmoji ? `${petEmoji} ` : ''}{a.pets?.name || 'Pet'}
              </Text>
              <Badge
                size="sm"
                dot
                status={status === 'missed' ? 'closed' : status}
                label={status === 'missed' ? 'NOT ATTENDED' : undefined}
              />
            </View>
            <View style={styles.timeRow}>
              <Ionicons name="time-outline" size={14} color={theme.accent} />
              <Text style={[type.smallStrong, { color: theme.accent }]}>{formatTime(a.appointment_date)}</Text>
              {tab === 'upcoming' && (
                <Text style={[type.caption, { color: theme.textMuted }]}>· {relativeLabel(a.appointment_date)}</Text>
              )}
              {!!a.pets?.species && (
                <Text style={[type.caption, styles.flex, { color: theme.textMuted, textAlign: 'right' }]} numberOfLines={1}>
                  {a.pets.species}
                </Text>
              )}
            </View>
            <MetaLine icon={isVet ? 'person-outline' : 'medkit-outline'}>{person}</MetaLine>
            {!!a.reason && <MetaLine icon="document-text-outline" lines={2}>{a.reason}</MetaLine>}
            {a.status === 'completed' && !!a.diagnosis && (
              <MetaLine icon="clipboard-outline" color={theme.text} strong lines={1}>{a.diagnosis}</MetaLine>
            )}
          </View>
        </View>

        {(showVetActions || canOwnerCancel) && (
          <View style={[styles.actions, { borderTopColor: theme.border, marginTop: space.md, paddingTop: space.md }]}>
            {showVetActions ? (
              <>
                <Button title="Confirm" icon="checkmark" size="sm" style={styles.flex} loading={busyId === a.id} onPress={() => changeStatus(a, 'confirmed')} />
                <Button title="Decline" icon="close" size="sm" variant="secondary" style={styles.flex} disabled={busyId === a.id} onPress={() => changeStatus(a, 'cancelled')} />
              </>
            ) : (
              <>
                <Button title="Reschedule" icon="repeat" size="sm" variant="secondary" style={styles.flex}
                  onPress={() => go('BookAppointment', { vetId: a.vet_id, vetName: a.vet?.name, rescheduleId: a.id, petName: a.pets?.name })} />
                <Button title="Cancel" size="sm" variant="danger" style={styles.flex} loading={busyId === a.id} disabled={!!busyId} onPress={() => changeStatus(a, 'cancelled')} />
              </>
            )}
          </View>
        )}
      </Card>
    );
  };

  const empty = tab === 'upcoming'
    ? isVet
      ? { mascot: 'cat', title: 'No upcoming appointments', message: 'A quiet day! New bookings will pop up here.' }
      : { mascot: 'dog', title: 'No upcoming appointments', message: 'Your vet is just a tap away — book one above.' }
    : { mascot: 'paw', title: 'No past appointments', message: 'Finished visits will be kept here for you.' };

  return (
    <Screen refreshing={refreshing} onRefresh={onRefresh}>
      <ScreenHeader
        title={isVet ? 'My Schedule' : 'Vet Appointments'}
        emoji={isVet ? '🗓️' : '🩺'}
        tone="sky"
        subtitle={isVet ? 'Your patients for the days ahead' : 'Check-ups and care for your furry family'}
        back={!inTab}
      />

      {/* Owners get local reminders for their bookings (vets don't). */}
      <RemindersOffNote enabled={!isVet} channelId="appointments" />

      {isVet ? (
        <FadeInView index={1}>
          <View style={styles.row}>
            <Button title="Availability" icon="time-outline" variant="secondary" size="sm" style={styles.flex} onPress={() => go('VetAvailability')} />
            <Button title="My Profile" icon="person-circle-outline" variant="secondary" size="sm" style={styles.flex} onPress={() => go('VetProfileEdit')} />
          </View>
          {!loading && !error && (
            <View style={[styles.row, { marginTop: space.sm }]}>
              <StatCard value={lists.upcoming.length} label="Upcoming" icon="calendar-outline" tone="sky" countUp />
              <StatCard value={pendingCount} label="To confirm" icon="hourglass-outline" tone="butter" countUp />
              <StatCard value={lists.past.length} label="Past" icon="checkmark-done-outline" tone="mint" countUp />
            </View>
          )}
        </FadeInView>
      ) : (
        <FadeInView index={1}>
          <Card tint="sky" elevated={false} style={styles.hero}>
            <View style={styles.heroRow}>
              <View style={styles.flex}>
                <Text style={[type.title, { color: theme.pastel.sky.fg }]}>Time for a check-up?</Text>
                <Text style={[type.small, { color: theme.text, marginTop: 2 }]}>
                  Pick a trusted vet and a time that suits you.
                </Text>
              </View>
              <Mascot name="dog" size={64} animated={false} />
            </View>
            <Button title="Book Appointment" icon="add-circle" onPress={() => go('VetList')} fullWidth style={{ marginTop: space.md }} />
          </Card>
        </FadeInView>
      )}

      <SegmentedTabs
        options={[
          { key: 'upcoming', label: 'Upcoming', count: lists.upcoming.length },
          { key: 'past', label: 'Past', count: lists.past.length },
        ]}
        value={tab}
        onChange={setTab}
        style={{ marginTop: space.md }}
      />

      {loading ? (
        <SkeletonList count={3} />
      ) : error ? (
        <ErrorState message={error} onRetry={retry} retrying={loading} />
      ) : list.length === 0 ? (
        <EmptyState compact mascot={empty.mascot} title={empty.title} message={empty.message} tone="sky" />
      ) : (
        <View>
          {list.map(renderCard)}
          <View style={styles.footerNote}>
            <PawIcon size={14} color={theme.textMuted} />
            <Text style={[type.caption, { color: theme.textMuted }]}>Tap a card for details{' '}</Text>
          </View>
        </View>
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  row: { flexDirection: 'row', gap: 10 },
  hero: { marginTop: 0 },
  heroRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  cardRow: { flexDirection: 'row', gap: 14 },
  tile: { width: 58, paddingVertical: 8, alignItems: 'center', alignSelf: 'flex-start' },
  cardTop: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  timeRow: { flexDirection: 'row', alignItems: 'center', gap: 5, marginTop: 4, marginBottom: 2 },
  metaLine: { flexDirection: 'row', alignItems: 'flex-start', gap: 6, marginTop: 4 },
  metaIcon: { marginTop: 2 },
  actions: { flexDirection: 'row', gap: 10, borderTopWidth: StyleSheet.hairlineWidth },
  footerNote: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, marginTop: 12 },
});
