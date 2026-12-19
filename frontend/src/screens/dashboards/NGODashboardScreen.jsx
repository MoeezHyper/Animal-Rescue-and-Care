import React, { useCallback, useEffect, useRef, useState } from 'react';
import { View, Text, StyleSheet, ScrollView, Pressable, Image, Alert } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useTheme } from '../../context/ThemeContext';
import { useAuth } from '../../context/AuthContext';
import { reportApi } from '../../api/index';
import ReportActionModal from '../../components/ReportActionModal';
import AssignRescuerSheet from '../../components/AssignRescuerSheet';
import { getErrorMessage } from '../../api/axiosClient';
import { useRegion } from '../../hooks/useRegion';
import { countryName } from '../../utils/regionData';
import {
  URGENCY_OPTIONS, getDeviceLocation, hideStartFor, openInMaps, reportSubject, timeAgo, formatDistance,
} from '../../utils/streetReports';
import {
  Screen,
  ScreenHeader,
  Card,
  Badge,
  Button,
  Chip,
  StatCard,
  SectionTitle,
  EmptyState,
  ErrorState,
  PawIcon,
  PawSpinner,
  SkeletonList,
  useToast,
} from '../../ui';
import { DashboardHero, PressableArea, QuickActionTile, greetingFor } from './DashboardKit';
import { NotificationBell } from '../../components/NotificationBell';
import { invalidateReportQueries, qk, TTL } from '../../utils/queryKeys';
import { useCachedQuery } from '../../hooks/useCachedQuery';

const EMPTY_LIST = [];

// Text-only filters: colour shows the selection, no emoji noise.
const STATUS_FILTERS = [
  { value: 'open', label: 'Open' },
  { value: 'pending', label: 'Pending' },
  { value: 'in_progress', label: 'In progress' },
  { value: 'resolved', label: 'Resolved' },
  { value: 'closed', label: 'Closed' },
  { value: '', label: 'All' },
];
// Urgency chips carry a coloured dot (most urgent first) and a matching tint.
const URGENCY_LOOK = {
  critical: { dot: '#EF4444', tone: 'rose' },
  high: { dot: '#F97316', tone: 'peach' },
  medium: { dot: '#EAB308', tone: 'butter' },
  low: { dot: '#22C55E', tone: 'mint' },
};
// "Everyone" is simply no rescuer filter (tap a selected chip to clear it).
const ASSIGN_FILTERS = [
  { value: 'me', label: 'Assigned to me' },
  { value: 'unassigned', label: 'Unassigned' },
];
const DEFAULT_STATUS = 'open';
// Where cases come from. "My country" also keeps reports with no country
// (older reports), so nothing an NGO saw before disappears.
const SCOPE_FILTERS = [
  { value: 'mine', label: 'My country' },
  { value: 'all', label: 'Everywhere' },
];

// Case counts, optionally for my country only (country=mine, ignored by older servers).
const fetchStats = (scope) =>
  reportApi
    .getStats(scope === 'mine' ? { country: 'mine' } : undefined)
    .then((res) => res?.data?.counts || null);

// Empty list. The NGO home already shows a mascot in its hero, so there the
// empty state is a quiet card (one mascot per screen).
function CasesEmpty({ withMascot, title, message, actionLabel, onAction }) {
  const { theme, type } = useTheme();
  if (withMascot) {
    return <EmptyState compact mascot="dog" title={title} message={message} actionLabel={actionLabel} onAction={onAction} />;
  }
  return (
    <Card elevated={false}>
      <View style={styles.quietEmpty}>
        <Text style={[type.title, { color: theme.text, textAlign: 'center' }]}>{title}</Text>
        <Text style={[type.small, { color: theme.textSecondary, textAlign: 'center' }]}>{message}</Text>
        {actionLabel && onAction ? (
          <Button title={actionLabel} size="sm" variant="secondary" onPress={onAction} style={styles.quietAction} />
        ) : null}
      </View>
    </Card>
  );
}

// Rescue coordination dashboard. Used as the NGO home screen and as the
// admin "RescueCoordination" screen (reached from the admin dashboard).
export default function NGODashboardScreen({ navigation, route }) {
  const { theme, type, space, radius } = useTheme();
  const toast = useToast();
  const { user, role } = useAuth();
  const isAdmin = role === 'admin';
  const embeddedForAdmin = route?.name === 'RescueCoordination';

  // The admin dashboard can open this list on a given status ('' = all cases).
  const paramStatus = route?.params?.status;
  const [status, setStatus] = useState(paramStatus ?? DEFAULT_STATUS);
  const [urgency, setUrgency] = useState('');
  const [assigned, setAssigned] = useState('');
  // NGOs start with their own country; admins look after the whole network.
  const [scope, setScope] = useState(isAdmin ? 'all' : 'mine');
  const { units } = useRegion();
  const [locState, setLocState] = useState('locating'); // locating | ok | off
  const [refreshing, setRefreshing] = useState(false);
  const [busyId, setBusyId] = useState(null);
  const [action, setAction] = useState(null); // { report, mode }
  const [assignFor, setAssignFor] = useState(null); // admin assign sheet
  // Latest location attempt: resolves to { lat, lng } or null (location off).
  const originRef = useRef(null);
  const mountedRef = useRef(true);
  const busyRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  // Opened again with another status: show that one, with the other filters cleared.
  useEffect(() => {
    if (paramStatus === undefined) return;
    setStatus(paramStatus);
    setUrgency('');
    setAssigned('');
  }, [paramStatus]);

  // One tap on a count shows exactly those cases.
  const showOnly = (nextStatus, nextAssigned = '') => {
    setStatus(nextStatus);
    setUrgency('');
    setAssigned(nextAssigned);
  };
  const filtered = status !== DEFAULT_STATUS || !!urgency || !!assigned;
  const allCases = status === '' && !urgency && !assigned; // the "All" chip and nothing else

  const locate = useCallback(() => {
    setLocState('locating');
    const attempt = getDeviceLocation({ timeoutMs: 8000 })
      .then(({ coords }) => ({ lat: coords.latitude, lng: coords.longitude }))
      .catch(() => null);
    originRef.current = attempt;
    attempt.then((o) => {
      if (mountedRef.current && originRef.current === attempt) setLocState(o ? 'ok' : 'off');
    });
    return attempt;
  }, []);

  // Declared before the queries below, so the first fetch already finds the
  // location attempt to wait for.
  useEffect(() => { locate(); }, [locate]);

  // Cached per filter set: shown instantly on return, refetched on focus when
  // stale and after any report change (invalidateReportQueries). The position
  // is not part of the key; each fetch waits for the current location attempt
  // so the list comes back nearest-first, and remembers whether it did.
  const casesQ = useCachedQuery(
    qk.reportCases({ status, urgency, assigned, role, scope }),
    async () => {
      const origin = await (originRef.current || null);
      const params = { limit: 50 };
      if (scope === 'mine') params.country = 'mine';
      if (status) params.status = status;
      if (urgency) params.urgency = urgency;
      if (assigned) params.assigned = assigned;
      if (origin) { params.lat = origin.lat; params.lng = origin.lng; }
      const res = await reportApi.getAll(params);
      return { reports: res?.data?.reports || [], near: !!origin, countryFilter: res?.data?.country_filter || null };
    },
    // A new filter keeps the previous list on screen until its cases arrive.
    { ttl: TTL.reports, keepPreviousData: true },
  );
  const statsQ = useCachedQuery(
    [...qk.reportStats(role), scope],
    () => fetchStats(scope),
    { ttl: TTL.reports },
  );

  const reports = casesQ.data?.reports || EMPTY_LIST;
  const counts = statsQ.data || null;
  // The country chips only show when the server can filter by country and knows mine.
  const countryFilter = casesQ.data?.countryFilter;
  const myCountry = countryFilter?.supported && countryFilter?.country ? countryFilter.country : null;
  const loading = casesQ.loading;
  const loadError = casesQ.error || statsQ.error;
  const error = loadError ? getErrorMessage(loadError, "Couldn't load rescue cases.") : null;

  // Cached cases sorted for another location state (e.g. location was off
  // last time, or was just switched on by "Tap to retry"): fetch them again.
  const casesNear = casesQ.isPreviousData ? undefined : casesQ.data?.near;
  const refetchCases = casesQ.refetch;
  useEffect(() => {
    if (locState === 'locating' || casesNear === undefined) return;
    if (casesNear !== (locState === 'ok')) refetchCases();
  }, [locState, casesNear, refetchCases]);

  const reload = () => Promise.all([casesQ.refetch(), statsQ.refetch()]);

  const onRefresh = async () => {
    if (refreshing) return;
    setRefreshing(true);
    try {
      await reload();
    } finally {
      if (mountedRef.current) setRefreshing(false);
    }
  };

  const accept = async (r) => {
    if (busyRef.current) return; // ignore double taps while a request is in flight
    busyRef.current = true;
    setBusyId(r.id);
    try {
      await reportApi.assign(r.id);
      invalidateReportQueries();
      await reload();
      if (mountedRef.current) toast.success(`${r.report_number || 'Case'} accepted. Thank you for helping!`);
    } catch (err) {
      Alert.alert('Could not accept case', getErrorMessage(err));
      reload();
    } finally {
      busyRef.current = false;
      if (mountedRef.current) setBusyId(null);
    }
  };

  const canEdit = (r) => isAdmin || !r.assigned_to || r.assigned_to === user?.id;
  const displayName = user?.name || user?.user_metadata?.full_name || user?.user_metadata?.name;
  const greeting = greetingFor();
  const lav = theme.pastel.lavender;
  // Horizontal chip rows bleed to the screen edges.
  const bleed = { flexGrow: 0, marginHorizontal: -space.screen };
  const bleedPad = { paddingHorizontal: space.screen, gap: 8, paddingBottom: 10 };

  return (
    <View style={styles.flex}>
      <Screen refreshing={refreshing} onRefresh={onRefresh} pattern>
        {embeddedForAdmin ? (
          <ScreenHeader
            title="Rescue cases"
            subtitle="Every case across the network"
            back
          />
        ) : (
          <DashboardHero
            celebrate="home"
            kicker={`${greeting.text} ${greeting.emoji}`}
            title={displayName}
            subtitle="Every rescue starts with you."
            mascot="heart"
            badge={{ icon: isAdmin ? 'shield-checkmark' : 'business', label: isAdmin ? 'Admin' : 'NGO Worker' }}
            action={<NotificationBell />}
          />
        )}

        {/* Case counts (tap to filter). Remount once counts arrive so the count-up runs on real numbers. */}
        <View style={styles.statsRow} key={counts ? 'ready' : 'waiting'}>
          <StatCard value={counts?.pending ?? '-'} label="Pending" icon="hourglass-outline" tone="butter" countUp index={0}
            onPress={() => showOnly('pending')} accessibilityLabel={`Pending: ${counts?.pending ?? 'unknown'}. Show pending cases`} />
          <StatCard value={counts?.in_progress ?? '-'} label="In progress" icon="pulse" tone="sky" countUp index={1}
            onPress={() => showOnly('in_progress')} accessibilityLabel={`In progress: ${counts?.in_progress ?? 'unknown'}. Show cases in progress`} />
          <StatCard value={counts?.resolved ?? '-'} label="Resolved" icon="checkmark-circle-outline" tone="mint" countUp index={2}
            onPress={() => showOnly('resolved')} accessibilityLabel={`Resolved: ${counts?.resolved ?? 'unknown'}. Show resolved cases`} />
        </View>

        {!isAdmin && counts && (
          <Card
            tint="lavender"
            elevated={false}
            onPress={() => showOnly('open', 'me')}
            accessibilityLabel={`${counts.assigned_to_me} active cases assigned to you. Show them`}
          >
            <View style={styles.mineRow}>
              <View style={[styles.mineIcon, { backgroundColor: theme.surface, borderRadius: radius.md }]}>
                <Ionicons name="hand-left-outline" size={18} color={lav.fg} />
              </View>
              <Text style={[type.smallStrong, styles.flex, { color: lav.fg }]}>
                {counts.assigned_to_me} active case{counts.assigned_to_me === 1 ? '' : 's'} assigned to you
              </Text>
              <Ionicons name="chevron-forward" size={18} color={lav.fg} />
            </View>
          </Card>
        )}

        {!embeddedForAdmin && (
          <View style={styles.actionsRow}>
            <QuickActionTile layout="row" icon="megaphone-outline" tone="rose" label="Report an animal" caption="Street reports"
              index={0} onPress={() => navigation.navigate('ReportTab', { screen: 'StreetReportHome', params: { start: 'form' }, pop: true })} style={styles.flex} />
            <QuickActionTile layout="row" icon="home-outline" tone="sky" label="Adoptions" caption="Your listings"
              index={1} onPress={() => navigation.navigate('Adoption', { tab: 'mine' })} style={styles.flex} />
          </View>
        )}

        <SectionTitle title="Rescue cases" subtitle="Tap a filter again to clear it" />
        {/* Row 1: case status (one always selected). */}
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={bleed} contentContainerStyle={bleedPad}>
          {STATUS_FILTERS.map((f) => (
            <Chip
              key={f.label}
              size="sm"
              label={f.label}
              selected={status === f.value}
              onPress={() => setStatus(f.value)}
              accessibilityLabel={`Status: ${f.label}`}
            />
          ))}
          {myCountry ? (
            <>
              <View style={[styles.filterDivider, styles.dividerCenter, { backgroundColor: theme.border }]} />
              {SCOPE_FILTERS.map((f) => (
                <Chip
                  key={f.value}
                  size="sm"
                  label={f.label}
                  selected={scope === f.value}
                  onPress={() => setScope(f.value)}
                  accessibilityLabel={f.value === 'mine'
                    ? `Cases in ${countryName(myCountry)}, plus reports with no country`
                    : 'Cases from every country'}
                />
              ))}
            </>
          ) : null}
        </ScrollView>
        {/* Row 2: optional urgency and rescuer filters; tap again to clear. */}
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={bleed} contentContainerStyle={[bleedPad, styles.filterRow2]}>
          {URGENCY_OPTIONS.slice().reverse().map((u) => {
            const look = URGENCY_LOOK[u.value] || {};
            return (
              <Chip
                key={u.value}
                size="sm"
                label={u.label}
                dot={look.dot}
                tone={look.tone}
                selected={urgency === u.value}
                onPress={() => setUrgency(urgency === u.value ? '' : u.value)}
                accessibilityLabel={`Urgency: ${u.label}`}
              />
            );
          })}
          <View style={[styles.filterDivider, { backgroundColor: theme.border }]} />
          {ASSIGN_FILTERS.filter((f) => !(isAdmin && f.value === 'me')).map((f) => (
            <Chip
              key={f.label}
              size="sm"
              label={f.label}
              icon={f.value === 'me' ? 'person-outline' : 'person-add-outline'}
              tone="sky"
              selected={assigned === f.value}
              onPress={() => setAssigned(assigned === f.value ? '' : f.value)}
              accessibilityLabel={`Rescuer: ${f.label}`}
            />
          ))}
        </ScrollView>

        <View style={styles.locLine}>
          {locState === 'locating' && (
            <View style={styles.locRow}>
              <PawSpinner size={13} color={theme.textSecondary} />
              <Text style={[type.caption, { color: theme.textSecondary }]}>Finding your location…{' '}</Text>
            </View>
          )}
          {locState === 'ok' && (
            <View style={styles.locRow}>
              <Ionicons name="navigate-outline" size={12} color={theme.textMuted} />
              <Text style={[type.caption, { color: theme.textMuted }]}>Sorted by nearest to you{' '}</Text>
            </View>
          )}
          {locState === 'off' && (
            <Pressable
              onPress={locate}
              accessibilityRole="button"
              accessibilityLabel="Location off, sorted by urgency. Tap to retry."
              style={({ pressed }) => [styles.locRow, styles.locOff, { backgroundColor: theme.warningSoft, borderRadius: radius.pill, opacity: pressed ? 0.7 : 1 }]}
            >
              <Ionicons name="location-outline" size={13} color={theme.warning} />
              <Text style={[type.caption, styles.shrink, { color: theme.warning }]}>Location off, sorted by urgency. Tap to retry.{' '}</Text>
            </Pressable>
          )}
        </View>

        {error && reports.length > 0 && <ErrorState compact message={error} onRetry={onRefresh} retrying={refreshing} />}
        {loading ? (
          <SkeletonList count={3} />
        ) : error && reports.length === 0 ? (
          <ErrorState message={error} onRetry={onRefresh} retrying={refreshing} />
        ) : reports.length === 0 ? (
          <CasesEmpty
            withMascot={embeddedForAdmin}
            title={!filtered ? 'No open cases right now' : allCases ? 'No street reports yet' : 'No cases match these filters'}
            message={filtered && !allCases ? 'Try another filter, or go back to the open cases.' : 'New reports will show up here.'}
            actionLabel={filtered && !allCases ? 'Show open cases' : undefined}
            onAction={() => showOnly(DEFAULT_STATUS)}
          />
        ) : reports.map((r, i) => {
          const mineCase = r.assigned_to === user?.id;
          const open = r.status === 'pending' || r.status === 'in_progress';
          return (
            <Card key={r.id} index={i}>
              <PressableArea onPress={() => navigation.navigate('ReportDetail', { id: r.id })} accessibilityLabel={`Open report ${r.report_number}`}>
                <View style={styles.cardTop}>
                  {r.image_url ? (
                    <Image source={{ uri: r.image_url }} style={[styles.thumb, { borderRadius: radius.md }]} />
                  ) : (
                    <View style={[styles.thumb, styles.thumbEmpty, { backgroundColor: theme.pastel.rose.bg, borderRadius: radius.md }]}>
                      <PawIcon size={28} color={theme.pastel.rose.fg} />
                    </View>
                  )}
                  <View style={styles.flex}>
                    <View style={styles.badgeRow}>
                      <Text style={[type.title, styles.flex, { color: theme.text }]} numberOfLines={1}>{reportSubject(r)}</Text>
                      {r.distance_km != null && (
                        <View style={[styles.distance, { backgroundColor: theme.primaryLight, borderRadius: radius.pill }]}>
                          <Ionicons name="navigate-outline" size={11} color={theme.primary} />
                          <Text style={[type.caption, { color: theme.primary }]}>{formatDistance(r.distance_km, units)}{' '}</Text>
                        </View>
                      )}
                    </View>
                    <Text style={[type.caption, styles.caseNumber, { color: theme.textSecondary }]} numberOfLines={1}>{r.report_number}</Text>
                    <View style={styles.pillRow}>
                      <Badge status={r.status} size="sm" />
                      {r.urgency && <Badge status={r.urgency} size="sm" dot />}
                    </View>
                    {!!r.description && (
                      <Text style={[type.small, styles.desc, { color: theme.text }]} numberOfLines={2}>{r.description}</Text>
                    )}
                  </View>
                </View>
                <View style={[styles.metaBox, { backgroundColor: theme.surfaceAlt, borderRadius: radius.sm }]}>
                  {r.address && (
                    <View style={styles.metaRow}>
                      <Ionicons name="location-outline" size={13} color={theme.textMuted} />
                      <Text style={[type.caption, styles.flex, { color: theme.textSecondary }]} numberOfLines={1}>{r.address}</Text>
                    </View>
                  )}
                  <View style={styles.metaRow}>
                    <Ionicons name="person-outline" size={13} color={theme.textMuted} />
                    <Text style={[type.caption, styles.flex, { color: theme.textSecondary }]} numberOfLines={1}>
                      {r.reporter?.name || 'Unknown'} · {timeAgo(r.created_at)}
                    </Text>
                  </View>
                  <View style={styles.metaRow}>
                    <Ionicons name="people-outline" size={13} color={mineCase ? theme.primary : theme.textMuted} />
                    <Text style={[type.caption, styles.flex, { color: mineCase ? theme.primary : theme.textSecondary }]} numberOfLines={1}>
                      {r.assignee?.name ? `Rescuer: ${mineCase ? 'You' : r.assignee.name}` : 'No rescuer yet'}
                    </Text>
                  </View>
                </View>
              </PressableArea>

              <View style={styles.btnRow}>
                {!isAdmin && open && !r.assigned_to && (
                  <Button title="Accept case" icon="hand-left-outline" size="sm" onPress={() => accept(r)} loading={busyId === r.id} style={styles.btn} />
                )}
                {isAdmin && open && (
                  <Button title="Assign rescuer" icon="people-outline" size="sm" onPress={() => setAssignFor(r)} style={styles.btn} />
                )}
                {canEdit(r) && r.status !== 'closed' && (
                  <Button title="Change status" icon="sync-outline" size="sm" variant="secondary" onPress={() => setAction({ report: r, mode: 'status' })} style={styles.btn} />
                )}
                <Button title="Add note" icon="create-outline" size="sm" variant="secondary" onPress={() => setAction({ report: r, mode: 'note' })} style={styles.btn} />
                <Button title="Map" icon="map-outline" size="sm" variant="secondary" onPress={() => openInMaps(r)} style={styles.btn} />
              </View>
            </Card>
          );
        })}
      </Screen>

      <ReportActionModal
        visible={!!action}
        report={action?.report}
        mode={action?.mode}
        hideStart={hideStartFor(action?.report, role)}
        onClose={() => setAction(null)}
        onDone={() => reload()}
      />

      <AssignRescuerSheet
        visible={!!assignFor}
        report={assignFor}
        onClose={() => setAssignFor(null)}
        onAssigned={() => reload()}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  statsRow: { flexDirection: 'row', gap: 10, marginBottom: 2 },
  mineRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  mineIcon: { width: 34, height: 34, alignItems: 'center', justifyContent: 'center' },
  actionsRow: { flexDirection: 'row', gap: 10, marginTop: 6 },
  locLine: { marginBottom: 6, marginTop: 2 },
  filterRow2: { alignItems: 'center' },
  filterDivider: { width: StyleSheet.hairlineWidth * 2, height: 18, marginHorizontal: 2 },
  dividerCenter: { alignSelf: 'center' },
  locRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  locOff: { alignSelf: 'flex-start', maxWidth: '100%', paddingVertical: 5, paddingHorizontal: 10 },
  shrink: { flexShrink: 1 },
  cardTop: { flexDirection: 'row', gap: 12 },
  thumb: { width: 72, height: 72 },
  thumbEmpty: { alignItems: 'center', justifyContent: 'center' },
  badgeRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  distance: { flexDirection: 'row', alignItems: 'center', gap: 3, paddingVertical: 2, paddingHorizontal: 8 },
  pillRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 6 },
  caseNumber: { marginTop: 1, fontVariant: ['tabular-nums'] },
  desc: { marginTop: 6 },
  metaBox: { marginTop: 12, paddingVertical: 8, paddingHorizontal: 10, gap: 4 },
  metaRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  btnRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 12 },
  btn: { flexGrow: 1 },
  quietEmpty: { alignItems: 'center', gap: 4 },
  quietAction: { marginTop: 10 },
});
