import React, { useState } from 'react';
import { View, Text, StyleSheet, Alert, ScrollView } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useTheme } from '../context/ThemeContext';
import { useAuth } from '../context/AuthContext';
import { appointmentApi } from '../api/index';
import {
  Screen, ScreenHeader, Card, Button, Badge, Chip, StatCard, EmptyState, ErrorState,
  SkeletonList, PawIcon, Mascot, FadeInView, PetFace, speciesEmoji, speciesKind, useToast,
} from '../ui';
import { possessive } from './ai/checks';
import { DAY_SHORT, formatDate, formatTime, relativeLabel, isActive, hasStarted, statusFor } from '../utils/appointmentFormat';
import { syncAppointmentReminders } from '../utils/appointmentReminders';
import { RemindersOffNote } from '../components/RemindersOffNote';
import { errorMessage, useMountedRef } from '../utils/screenHelpers';
import { useCachedQuery } from '../hooks/useCachedQuery';
import { useStaleErrorToast } from '../hooks/useStaleErrorToast';
import { invalidateAppointmentQueries, qk, TTL } from '../utils/queryKeys';
import { withDr } from "../utils/vetName";

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

// Calendar-page tile shown at the left of each appointment card.
function DateTile({ iso, muted }) {
  const { theme, type, radius } = useTheme();
  const d = new Date(iso);
  const valid = !Number.isNaN(d.getTime());
  const p = muted ? { bg: theme.surfaceAlt, fg: theme.textSecondary } : theme.pastel.sky;
  return (
    <View style={[styles.tile, { backgroundColor: p.bg, borderRadius: radius.md }]}>
      <Text style={[type.caption, { color: p.fg }]}>{valid ? MONTHS[d.getMonth()] : '-'}</Text>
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

// "Vet visits" for pet owners, "My schedule" for vets, "All appointments" for
// admins. Also the root of the vet's Schedule tab (ScheduleStack), where the
// screens it opens live in the same stack, so Back stays in the tab.
export default function VetAppointmentsScreen({ navigation, route }) {
  const { theme, type, space } = useTheme();
  const toast = useToast();
  const { role, user } = useAuth();
  const isVet = role === 'vet';
  const isAdmin = role === 'admin';
  const inTab = route?.name === 'ScheduleHome';
  const [tab, setTab] = useState('upcoming');
  const [busyId, setBusyId] = useState(null);
  const [refreshing, setRefreshing] = useState(false);
  const mounted = useMountedRef();

  const go = (screen, params) => navigation.navigate(screen, params);

  // Both lists are cached (short TTL - the other side can change a booking)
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

  // Confirm applies at once; cancel always asks first. Both end with one toast.
  const setStatus = async (a, status) => {
    if (busyId) return;
    setBusyId(a.id);
    try {
      await appointmentApi.update(a.id, { status });
      invalidateAppointmentQueries();
      await reload();
      if (mounted.current) {
        toast.success(status === 'confirmed' ? `${possessive(a.pets?.name)} visit confirmed` : 'Visit cancelled');
      }
    } catch (e) {
      Alert.alert("Couldn't update the visit", errorMessage(e));
    } finally {
      if (mounted.current) setBusyId(null);
    }
  };
  const confirmCancel = (a) => {
    if (busyId) return;
    Alert.alert(`Cancel ${possessive(a.pets?.name)} visit?`, `${formatDate(a.appointment_date)} · ${formatTime(a.appointment_date)}`, [
      { text: 'Keep it', style: 'cancel' },
      { text: 'Cancel visit', style: 'destructive', onPress: () => setStatus(a, 'cancelled') },
    ]);
  };

  const list = lists[tab];
  const pendingCount = lists.upcoming.filter((a) => a.status === 'pending').length;

  const renderCard = (a, i) => {
    const status = statusFor(a);
    // Owner actions only on your own bookings (an admin sees everyone's).
    const canOwnerCancel = !isVet && a.owner_id === user?.id && isActive(a) && !hasStarted(a);
    const showVetActions = isVet && a.status === 'pending' && tab === 'upcoming';
    // Cats and dogs get the drawn face; other species keep their emoji.
    const petKind = speciesKind(a.pets?.species);
    const petEmoji = petKind ? null : speciesEmoji(a.pets?.species);
    const vetName = a.vet?.name ? withDr(a.vet.name) : 'Former vet';
    const ownerName = a.owner?.name || 'Former user';
    const person = isVet ? ownerName : isAdmin ? `${ownerName} · ${vetName}` : vetName;
    return (
      <Card
        key={a.id}
        index={i}
        onPress={() => go('AppointmentDetail', { appointmentId: a.id, appointment: a })}
        accessibilityLabel={`${possessive(a.pets?.name)} visit on ${formatDate(a.appointment_date)} at ${formatTime(a.appointment_date)}`}
      >
        <View style={styles.cardRow}>
          <DateTile iso={a.appointment_date} muted={tab === 'past'} />
          <View style={styles.flex}>
            <View style={styles.cardTop}>
              {petKind ? <PetFace species={petKind} size={22} /> : null}
              <Text style={[type.title, styles.flex, { color: theme.text }]} numberOfLines={1}>
                {petEmoji ? `${petEmoji} ` : ''}{a.pets?.name || 'Pet'}
              </Text>
              <Badge
                size="sm"
                dot
                status={status === 'missed' ? 'closed' : status}
                label={status === 'missed' ? 'NOT CLOSED' : status === 'pending' ? 'REQUESTED' : undefined}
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
            <MetaLine icon={isVet ? 'person-outline' : 'medkit-outline'} lines={1}>{person}</MetaLine>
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
                <Button title="Confirm" icon="checkmark" size="sm" style={styles.flex} loading={busyId === a.id} disabled={!!busyId} onPress={() => setStatus(a, 'confirmed')} />
                <Button title="Cancel" size="sm" variant="secondary" style={styles.flex} disabled={!!busyId} onPress={() => confirmCancel(a)} />
              </>
            ) : (
              <>
                <Button title="Reschedule" icon="repeat" size="sm" variant="secondary" style={styles.flex}
                  onPress={() => go('BookAppointment', { vetId: a.vet_id, vetName: a.vet?.name, rescheduleId: a.id, petId: a.pet_id, petName: a.pets?.name })} />
                <Button title="Cancel" size="sm" variant="danger" style={styles.flex} loading={busyId === a.id} disabled={!!busyId} onPress={() => confirmCancel(a)} />
              </>
            )}
          </View>
        )}
      </Card>
    );
  };

  const empty = isAdmin
    ? { title: 'No bookings yet', message: tab === 'upcoming' ? 'New bookings will show up here.' : 'Finished visits will show up here.' }
    : tab === 'upcoming'
      ? isVet
        ? { title: 'No upcoming visits', message: 'A quiet day. New bookings will show up here.' }
        : { title: 'No upcoming visits', message: 'Book one above when your pet needs a check-up.' }
      : { title: 'No past visits', message: 'Finished visits will be kept here.' };
  const header = isVet
    ? { title: 'My schedule', subtitle: 'Your patients for the days ahead' }
    : isAdmin
      ? { title: 'All appointments', subtitle: 'Every booking on the platform' }
      : { title: 'Vet visits', subtitle: 'Check-ups for your pets' };

  return (
    <Screen refreshing={refreshing} onRefresh={onRefresh}>
      <ScreenHeader title={header.title} tone="sky" subtitle={header.subtitle} back={!inTab} />

      {/* Owners get local reminders for their bookings (vets don't). */}
      <RemindersOffNote enabled={!isVet} channelId="appointments" />

      {isVet ? (
        <FadeInView index={1}>
          <View style={styles.row}>
            <Button title="My hours" icon="time-outline" variant="secondary" size="sm" style={styles.flex} onPress={() => go('VetAvailability')} />
            <Button title="Clinic profile" icon="person-circle-outline" variant="secondary" size="sm" style={styles.flex} onPress={() => go('VetProfileEdit')} />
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
            <Button title="Book a vet visit" icon="add-circle" onPress={() => go('VetList')} fullWidth style={{ marginTop: space.md }} />
          </Card>
        </FadeInView>
      )}

      {/* Which appointments to show (one always selected). */}
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        style={{ flexGrow: 0, marginHorizontal: -space.screen, marginTop: space.md }}
        contentContainerStyle={{ paddingHorizontal: space.screen, gap: 8, paddingBottom: 10 }}
      >
        {[
          { key: 'upcoming', label: 'Upcoming', count: lists.upcoming.length },
          { key: 'past', label: 'Past', count: lists.past.length },
        ].map((f) => (
          <Chip
            key={f.key}
            size="sm"
            label={`${f.label} (${f.count})`}
            selected={tab === f.key}
            onPress={() => setTab(f.key)}
            accessibilityLabel={`Show: ${f.label}, ${f.count}`}
          />
        ))}
      </ScrollView>

      {loading ? (
        <SkeletonList count={3} />
      ) : error ? (
        <ErrorState message={error} onRetry={retry} retrying={loading} />
      ) : list.length === 0 && isVet ? (
        <EmptyState compact mascot={tab === 'upcoming' ? 'cat' : 'paw'} title={empty.title} message={empty.message} tone="sky" />
      ) : list.length === 0 ? (
        // Text only: the hero above already has the mascot.
        <Card elevated={false} style={styles.emptyCard}>
          <Text style={[type.title, { color: theme.text, textAlign: 'center' }]}>{empty.title}</Text>
          <Text style={[type.small, { color: theme.textSecondary, textAlign: 'center', marginTop: 2 }]}>{empty.message}</Text>
        </Card>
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
  emptyCard: { paddingVertical: 20 },
  footerNote: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, marginTop: 12 },
});
