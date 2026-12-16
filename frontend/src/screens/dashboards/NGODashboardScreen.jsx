import React, { useCallback, useEffect, useRef, useState } from 'react';
import { View, Text, StyleSheet, ScrollView, Pressable, Modal, Image, Alert } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect } from '@react-navigation/native';
import Animated from 'react-native-reanimated';
import { useTheme } from '../../context/ThemeContext';
import { useAuth } from '../../context/AuthContext';
import { reportApi } from '../../api/index';
import ReportActionModal from '../../components/ReportActionModal';
import { getErrorMessage } from '../../api/axiosClient';
import {
  URGENCY_OPTIONS, getDeviceLocation, openInMaps, timeAgo, formatDistance,
} from '../../utils/streetReports';
import {
  Screen,
  ScreenHeader,
  Card,
  Badge,
  Button,
  Chip,
  Avatar,
  StatCard,
  SectionTitle,
  EmptyState,
  ErrorState,
  IconButton,
  PawIcon,
  PawLoader,
  PawSpinner,
  SkeletonList,
  useToast,
  fadeIn,
} from '../../ui';
import { DashboardHero, PressableArea, QuickActionTile, greetingFor } from './DashboardKit';
import { NotificationBell } from '../../components/NotificationBell';
import { invalidateReportQueries } from '../../utils/queryKeys';

const STATUS_FILTERS = [
  { value: 'open', label: '🚨 Open' },
  { value: 'pending', label: '⏳ Pending' },
  { value: 'in_progress', label: '🚑 In Progress' },
  { value: 'resolved', label: '✅ Resolved' },
  { value: 'closed', label: '📁 Closed' },
  { value: '', label: 'All' },
];
const ASSIGN_FILTERS = [
  { value: '', label: 'Everyone' },
  { value: 'me', label: '🙋 Assigned to me' },
  { value: 'unassigned', label: 'Unassigned' },
];

// Rescue coordination dashboard. Used as the NGO home screen and as the
// admin "RescueCoordination" screen (reached from the admin dashboard).
export default function NGODashboardScreen({ navigation, route }) {
  const { theme, type, space, radius, shadow } = useTheme();
  const toast = useToast();
  const { user, role } = useAuth();
  const isAdmin = role === 'admin';
  const embeddedForAdmin = route?.name === 'RescueCoordination';

  const [reports, setReports] = useState([]);
  const [counts, setCounts] = useState(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState(null);
  const [status, setStatus] = useState('open');
  const [urgency, setUrgency] = useState('');
  const [assigned, setAssigned] = useState('');
  const [origin, setOrigin] = useState(null);
  const [locState, setLocState] = useState('locating'); // locating | ok | off
  const [busyId, setBusyId] = useState(null);
  const [action, setAction] = useState(null); // { report, mode }
  const [assignFor, setAssignFor] = useState(null); // admin assign modal
  const [rescuers, setRescuers] = useState(null);
  const loadSeq = useRef(0);
  const mountedRef = useRef(true);
  const busyRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  const locate = useCallback(async () => {
    setLocState('locating');
    try {
      const { coords } = await getDeviceLocation({ timeoutMs: 8000 });
      if (!mountedRef.current) return;
      setOrigin({ lat: coords.latitude, lng: coords.longitude });
      setLocState('ok');
    } catch {
      if (mountedRef.current) setLocState('off');
    }
  }, []);

  useEffect(() => { locate(); }, [locate]);

  const load = useCallback(async () => {
    const seq = ++loadSeq.current;
    try {
      setError(null);
      const params = { limit: 50 };
      if (status) params.status = status;
      if (urgency) params.urgency = urgency;
      if (assigned) params.assigned = assigned;
      if (origin) { params.lat = origin.lat; params.lng = origin.lng; }
      const [listRes, statsRes] = await Promise.all([reportApi.getAll(params), reportApi.getStats()]);
      if (seq !== loadSeq.current || !mountedRef.current) return;
      setReports(listRes?.data?.reports || []);
      setCounts(statsRes?.data?.counts || null);
    } catch (err) {
      if (seq === loadSeq.current && mountedRef.current) setError(getErrorMessage(err, "Couldn't load rescue cases."));
    } finally {
      if (seq === loadSeq.current && mountedRef.current) setLoading(false);
    }
  }, [status, urgency, assigned, origin]);

  // Reloads on focus and whenever filters/location change (the callback identity
  // changes). Waits for the first location attempt so the list is nearest-first.
  useFocusEffect(useCallback(() => { if (locState !== 'locating') load(); }, [load, locState]));

  const onRefresh = async () => {
    if (refreshing) return;
    setRefreshing(true);
    try {
      await load();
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
      await load();
      if (mountedRef.current) toast.success(`Case ${r.report_number || ''} accepted — thank you for helping!`, { emoji: '🐾' });
    } catch (err) {
      Alert.alert('Could not accept case', getErrorMessage(err));
      load();
    } finally {
      busyRef.current = false;
      if (mountedRef.current) setBusyId(null);
    }
  };

  const openAssign = async (r) => {
    setAssignFor(r);
    if (!rescuers) {
      try {
        const res = await reportApi.getRescuers();
        if (mountedRef.current) setRescuers(res?.data?.rescuers || []);
      } catch (err) {
        if (!mountedRef.current) return;
        setAssignFor(null);
        Alert.alert('Could not load rescuers', getErrorMessage(err));
      }
    }
  };

  const assignTo = async (rescuer) => {
    const r = assignFor;
    if (!r || busyRef.current) return;
    busyRef.current = true;
    setAssignFor(null);
    setBusyId(r.id);
    try {
      await reportApi.assign(r.id, { user_id: rescuer.id });
      invalidateReportQueries();
      await load();
      if (mountedRef.current) toast.success(`Assigned to ${rescuer.name}`);
    } catch (err) {
      Alert.alert('Could not assign', getErrorMessage(err));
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
            title="Rescue Cases"
            emoji="🚑"
            tone="rose"
            subtitle="🛡️ Admin · Rescue Coordination"
            back
          />
        ) : (
          <DashboardHero
            kicker={`${greeting.text} ${greeting.emoji}`}
            title={displayName}
            subtitle="Every rescue starts with you."
            mascot="heart"
            badge={{ icon: isAdmin ? 'shield-checkmark' : 'business', label: isAdmin ? 'Admin · Rescue Coordination' : 'NGO Rescuer' }}
            action={<NotificationBell />}
          />
        )}

        {/* Case counts (tap to filter). Remount once counts arrive so the count-up runs on real numbers. */}
        <View style={styles.statsRow} key={counts ? 'ready' : 'waiting'}>
          <StatCard value={counts?.pending ?? '–'} label="Pending" icon="hourglass-outline" tone="butter" countUp index={0}
            onPress={() => setStatus('pending')} accessibilityLabel={`Pending: ${counts?.pending ?? 'unknown'}. Show pending cases`} />
          <StatCard value={counts?.in_progress ?? '–'} label="In Progress" icon="pulse" tone="sky" countUp index={1}
            onPress={() => setStatus('in_progress')} accessibilityLabel={`In Progress: ${counts?.in_progress ?? 'unknown'}. Show cases in progress`} />
          <StatCard value={counts?.resolved ?? '–'} label="Resolved" icon="checkmark-circle-outline" tone="mint" countUp index={2}
            onPress={() => setStatus('resolved')} accessibilityLabel={`Resolved: ${counts?.resolved ?? 'unknown'}. Show resolved cases`} />
        </View>

        {!isAdmin && counts && (
          <Card
            tint="lavender"
            elevated={false}
            onPress={() => { setAssigned('me'); setStatus('open'); }}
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
            <QuickActionTile layout="row" icon="megaphone-outline" tone="rose" label="Report Animal" caption="Spotted one in need?"
              index={0} onPress={() => navigation.navigate('StreetReport')} style={styles.flex} />
            <QuickActionTile layout="row" icon="home-outline" tone="sky" label="Adoptions" caption="Your listings"
              index={1} onPress={() => navigation.navigate('Adoption', { tab: 'mine' })} style={styles.flex} />
          </View>
        )}

        <SectionTitle title="Rescue Cases" emoji="🚑" subtitle="Filter by status, urgency or rescuer" />
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={bleed} contentContainerStyle={bleedPad}>
          {STATUS_FILTERS.map((f) => (
            <Chip key={f.label} size="sm" label={f.label} selected={status === f.value} onPress={() => setStatus(f.value)} />
          ))}
        </ScrollView>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={bleed} contentContainerStyle={bleedPad}>
          <Chip size="sm" label="Any urgency" selected={!urgency} onPress={() => setUrgency('')} />
          {URGENCY_OPTIONS.slice().reverse().map((u) => (
            <Chip key={u.value} size="sm" label={`${u.emoji} ${u.label}`} selected={urgency === u.value} onPress={() => setUrgency(u.value)} />
          ))}
        </ScrollView>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={bleed} contentContainerStyle={bleedPad}>
          {ASSIGN_FILTERS.filter((f) => !(isAdmin && f.value === 'me')).map((f) => (
            <Chip key={f.label} size="sm" label={f.label} selected={assigned === f.value} onPress={() => setAssigned(f.value)} />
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
              <Ionicons name="navigate" size={13} color={theme.primary} />
              <Text style={[type.caption, { color: theme.textSecondary }]}>Sorted by nearest to you{' '}</Text>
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
              <Text style={[type.caption, styles.shrink, { color: theme.warning }]}>Location off — sorted by urgency. Tap to retry.{' '}</Text>
            </Pressable>
          )}
        </View>

        {error && reports.length > 0 && <ErrorState compact message={error} onRetry={onRefresh} retrying={refreshing} />}
        {loading ? (
          <SkeletonList count={3} />
        ) : error && reports.length === 0 ? (
          <ErrorState message={error} onRetry={onRefresh} retrying={refreshing} />
        ) : reports.length === 0 ? (
          <EmptyState compact mascot="dog" title="No cases match these filters 🎉" message="Nothing waiting here right now — try another filter." />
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
                      <Text style={[type.title, styles.flex, { color: theme.text }]} numberOfLines={1}>{r.report_number}</Text>
                      {r.distance_km != null && (
                        <View style={[styles.distance, { backgroundColor: theme.primaryLight, borderRadius: radius.pill }]}>
                          <Ionicons name="navigate-outline" size={11} color={theme.primary} />
                          <Text style={[type.caption, { color: theme.primary }]}>{formatDistance(r.distance_km)}{' '}</Text>
                        </View>
                      )}
                    </View>
                    <View style={styles.pillRow}>
                      <Badge status={r.status} size="sm" />
                      {r.urgency && <Badge status={r.urgency} size="sm" dot />}
                    </View>
                    <Text style={[type.small, styles.desc, { color: theme.text }]} numberOfLines={2}>
                      {[r.species, r.animal_condition, r.description].filter(Boolean).join(' — ') || 'No description'}
                    </Text>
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
                      {r.assignee?.name ? (mineCase ? 'You' : r.assignee.name) : 'Unassigned'}
                    </Text>
                  </View>
                </View>
              </PressableArea>

              <View style={styles.btnRow}>
                {!isAdmin && open && !r.assigned_to && (
                  <Button title="Accept" icon="hand-left-outline" size="sm" onPress={() => accept(r)} loading={busyId === r.id} style={styles.btn} />
                )}
                {isAdmin && open && (
                  <Button title="Assign" icon="people-outline" size="sm" onPress={() => openAssign(r)} loading={busyId === r.id} style={styles.btn} />
                )}
                {canEdit(r) && r.status !== 'closed' && (
                  <Button title="Status" icon="sync-outline" size="sm" variant="secondary" onPress={() => setAction({ report: r, mode: 'status' })} style={styles.btn} />
                )}
                <Button title="Note" icon="create-outline" size="sm" variant="secondary" onPress={() => setAction({ report: r, mode: 'note' })} style={styles.btn} />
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
        onClose={() => setAction(null)}
        onDone={() => load()}
      />

      <Modal visible={!!assignFor} transparent animationType="fade" onRequestClose={() => setAssignFor(null)}>
        <Pressable
          style={[styles.backdrop, { backgroundColor: theme.overlay }]}
          onPress={() => setAssignFor(null)}
          accessible={false}
        >
          <Animated.View
            entering={fadeIn(0, 160)}
            style={[styles.assignSheet, { backgroundColor: theme.card, borderRadius: radius.xl }, shadow.lg]}
            onStartShouldSetResponder={() => true}
          >
            <View style={styles.sheetHeader}>
              <Text style={[type.h3, styles.flex, { color: theme.text }]} numberOfLines={1}>👥 Assign {assignFor?.report_number}</Text>
              <IconButton name="close" size="sm" variant="surface" accessibilityLabel="Close" onPress={() => setAssignFor(null)} />
            </View>
            {!rescuers ? <PawLoader size="sm" label="Finding rescuers…" /> : rescuers.length === 0 ? (
              <EmptyState compact mascot="cat" title="No NGO rescuers registered yet." />
            ) : (
              <ScrollView style={styles.sheetList}>
                {rescuers.map((n, i) => {
                  const current = assignFor?.assigned_to === n.id;
                  return (
                    <Animated.View key={n.id} entering={i < 6 ? fadeIn(i * 30) : undefined}>
                      <Pressable
                        onPress={() => assignTo(n)}
                        accessibilityRole="button"
                        accessibilityLabel={`Assign to ${n.name}${current ? ', current' : ''}`}
                        android_ripple={{ color: theme.primaryLight }}
                        style={({ pressed }) => [styles.rescuerRow, { borderColor: theme.border, opacity: pressed ? 0.7 : 1 }]}
                      >
                        <Avatar name={n.name} size={38} />
                        <View style={styles.flex}>
                          <Text style={[type.bodyStrong, { color: theme.text }]} numberOfLines={1}>
                            {n.name}{current ? '  (current)' : ''}
                          </Text>
                          <Text style={[type.caption, { color: theme.textSecondary }]} numberOfLines={1}>{n.email}</Text>
                        </View>
                        <Ionicons name="chevron-forward" size={16} color={theme.textMuted} />
                      </Pressable>
                    </Animated.View>
                  );
                })}
              </ScrollView>
            )}
          </Animated.View>
        </Pressable>
      </Modal>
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
  locRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  locOff: { alignSelf: 'flex-start', maxWidth: '100%', paddingVertical: 5, paddingHorizontal: 10 },
  shrink: { flexShrink: 1 },
  cardTop: { flexDirection: 'row', gap: 12 },
  thumb: { width: 72, height: 72 },
  thumbEmpty: { alignItems: 'center', justifyContent: 'center' },
  badgeRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  distance: { flexDirection: 'row', alignItems: 'center', gap: 3, paddingVertical: 2, paddingHorizontal: 8 },
  pillRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 6 },
  desc: { marginTop: 6 },
  metaBox: { marginTop: 12, paddingVertical: 8, paddingHorizontal: 10, gap: 4 },
  metaRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  btnRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 12 },
  btn: { flexGrow: 1 },
  backdrop: { flex: 1, justifyContent: 'center', padding: 24 },
  assignSheet: { padding: 20 },
  sheetHeader: { flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 12 },
  sheetList: { maxHeight: 360 },
  rescuerRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 12, borderBottomWidth: StyleSheet.hairlineWidth * 2 },
});
