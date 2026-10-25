import React, { useCallback, useEffect, useRef, useState } from 'react';
import { View, Text, StyleSheet, ScrollView, TouchableOpacity, RefreshControl, ActivityIndicator, Alert, Modal, Image } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { useTheme } from '../../context/ThemeContext';
import { useAuth } from '../../context/AuthContext';
import { reportApi } from '../../api/index';
import { Card } from '../../components/Card';
import { Badge } from '../../components/Badge';
import { Button } from '../../components/Button';
import ReportActionModal from '../../components/ReportActionModal';
import {
  URGENCY_OPTIONS, getDeviceLocation, openInMaps, timeAgo, formatDistance,
} from '../../utils/streetReports';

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

function Chip({ label, active, onPress, theme }) {
  return (
    <TouchableOpacity
      onPress={onPress}
      style={[styles.chip, { borderColor: active ? theme.primary : theme.border, backgroundColor: active ? theme.primaryLight : theme.surface }]}
    >
      <Text style={[styles.chipText, { color: active ? theme.primary : theme.text }]}>{label}</Text>
    </TouchableOpacity>
  );
}

// Rescue coordination dashboard. Used as the NGO home screen and as the
// admin "RescueCoordination" screen (reached from the admin dashboard).
export default function NGODashboardScreen({ navigation, route }) {
  const { theme } = useTheme();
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

  const locate = useCallback(async () => {
    setLocState('locating');
    try {
      const { coords } = await getDeviceLocation({ timeoutMs: 8000 });
      setOrigin({ lat: coords.latitude, lng: coords.longitude });
      setLocState('ok');
    } catch {
      setLocState('off');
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
      if (seq !== loadSeq.current) return;
      setReports(listRes.data.reports || []);
      setCounts(statsRes.data.counts);
    } catch (err) {
      if (seq === loadSeq.current) setError(err.message);
    } finally {
      if (seq === loadSeq.current) setLoading(false);
    }
  }, [status, urgency, assigned, origin]);

  // Reloads on focus and whenever filters/location change (the callback identity
  // changes). Waits for the first location attempt so the list is nearest-first.
  useFocusEffect(useCallback(() => { if (locState !== 'locating') load(); }, [load, locState]));

  const onRefresh = async () => { setRefreshing(true); await load(); setRefreshing(false); };

  const accept = async (r) => {
    setBusyId(r.id);
    try {
      await reportApi.assign(r.id);
      await load();
    } catch (err) {
      Alert.alert('Could not accept case', err.message);
      load();
    } finally { setBusyId(null); }
  };

  const openAssign = async (r) => {
    setAssignFor(r);
    if (!rescuers) {
      try {
        const res = await reportApi.getRescuers();
        setRescuers(res.data.rescuers || []);
      } catch (err) {
        setAssignFor(null);
        Alert.alert('Could not load rescuers', err.message);
      }
    }
  };

  const assignTo = async (rescuer) => {
    const r = assignFor;
    setAssignFor(null);
    setBusyId(r.id);
    try {
      await reportApi.assign(r.id, { user_id: rescuer.id });
      await load();
    } catch (err) {
      Alert.alert('Could not assign', err.message);
    } finally { setBusyId(null); }
  };

  const canEdit = (r) => isAdmin || !r.assigned_to || r.assigned_to === user?.id;
  const displayName = user?.name || user?.user_metadata?.full_name || user?.user_metadata?.name;

  const stat = (emoji, num, label, color, filter) => (
    <TouchableOpacity style={{ flex: 1 }} onPress={() => setStatus(filter)} activeOpacity={0.8}>
      <Card style={[styles.statCard, { borderLeftColor: color, borderLeftWidth: 4 }]}>
        <Text style={styles.statEmoji}>{emoji}</Text>
        <Text style={[styles.statNum, { color: theme.text }]}>{num ?? '–'}</Text>
        <Text style={[styles.statLabel, { color: theme.textSecondary }]}>{label}</Text>
      </Card>
    </TouchableOpacity>
  );

  return (
    <View style={{ flex: 1, backgroundColor: theme.background }}>
      <ScrollView contentContainerStyle={styles.container}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}>
        {embeddedForAdmin && (
          <TouchableOpacity onPress={() => navigation.goBack()} style={{ marginBottom: 12 }}>
            <Text style={{ color: theme.primary, fontWeight: '700', fontSize: 15 }}>← Back</Text>
          </TouchableOpacity>
        )}
        <View style={styles.header}>
          <View style={{ flex: 1 }}>
            <Text style={[styles.role, { color: '#7c3aed' }]}>{isAdmin ? '🛡️ Admin · Rescue Coordination' : '🏢 NGO Rescuer'}</Text>
            <Text style={[styles.name, { color: theme.text }]}>{embeddedForAdmin ? 'Rescue Cases' : displayName}</Text>
          </View>
        </View>

        <View style={styles.statsRow}>
          {stat('⏳', counts?.pending, 'Pending', '#d97706', 'pending')}
          {stat('🚑', counts?.in_progress, 'In Progress', '#2563eb', 'in_progress')}
          {stat('✅', counts?.resolved, 'Resolved', '#16a34a', 'resolved')}
        </View>
        {!isAdmin && counts && (
          <TouchableOpacity onPress={() => { setAssigned('me'); setStatus('open'); }}>
            <Text style={[styles.mine, { color: theme.primary }]}>🙋 {counts.assigned_to_me} active case{counts.assigned_to_me === 1 ? '' : 's'} assigned to you →</Text>
          </TouchableOpacity>
        )}

        {!embeddedForAdmin && (
          <View style={styles.actionsRow}>
            <TouchableOpacity style={[styles.actionBtn, { backgroundColor: '#fee2e2' }]} onPress={() => navigation.navigate('StreetReport')}>
              <Text style={styles.actionEmoji}>📍</Text>
              <Text style={styles.actionLabel}>Report Animal</Text>
            </TouchableOpacity>
            <TouchableOpacity style={[styles.actionBtn, { backgroundColor: '#dbeafe' }]} onPress={() => navigation.navigate('Adoption')}>
              <Text style={styles.actionEmoji}>🏠</Text>
              <Text style={styles.actionLabel}>Adoptions</Text>
            </TouchableOpacity>
          </View>
        )}

        <Text style={[styles.section, { color: theme.text }]}>🚑 Rescue Cases</Text>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chipRow}>
          {STATUS_FILTERS.map((f) => <Chip key={f.label} label={f.label} active={status === f.value} onPress={() => setStatus(f.value)} theme={theme} />)}
        </ScrollView>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chipRow}>
          <Chip label="Any urgency" active={!urgency} onPress={() => setUrgency('')} theme={theme} />
          {URGENCY_OPTIONS.slice().reverse().map((u) => (
            <Chip key={u.value} label={`${u.emoji} ${u.label}`} active={urgency === u.value} onPress={() => setUrgency(u.value)} theme={theme} />
          ))}
        </ScrollView>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chipRow}>
          {ASSIGN_FILTERS.filter((f) => !(isAdmin && f.value === 'me')).map((f) => (
            <Chip key={f.label} label={f.label} active={assigned === f.value} onPress={() => setAssigned(f.value)} theme={theme} />
          ))}
        </ScrollView>

        <View style={styles.locLine}>
          {locState === 'locating' && <Text style={[styles.locText, { color: theme.textSecondary }]}>📡 Finding your location…</Text>}
          {locState === 'ok' && <Text style={[styles.locText, { color: theme.textSecondary }]}>📍 Sorted by nearest to you</Text>}
          {locState === 'off' && (
            <TouchableOpacity onPress={locate}>
              <Text style={[styles.locText, { color: theme.warning }]}>⚠️ Location off — sorted by urgency. Tap to retry.</Text>
            </TouchableOpacity>
          )}
        </View>

        {error && <Text style={[styles.locText, { color: theme.error, marginBottom: 8 }]}>⚠️ {error}</Text>}
        {loading ? (
          <ActivityIndicator color={theme.primary} style={{ marginTop: 20 }} />
        ) : reports.length === 0 ? (
          <Card style={{ alignItems: 'center' }}>
            <Text style={{ fontSize: 32 }}>🎉</Text>
            <Text style={[styles.reportDesc, { color: theme.textSecondary, textAlign: 'center' }]}>No cases match these filters.</Text>
          </Card>
        ) : reports.map((r) => {
          const mineCase = r.assigned_to === user?.id;
          const open = r.status === 'pending' || r.status === 'in_progress';
          return (
            <Card key={r.id} style={styles.reportCard}>
              <TouchableOpacity activeOpacity={0.8} onPress={() => navigation.navigate('ReportDetail', { id: r.id })}>
                <View style={styles.cardTop}>
                  {r.image_url ? <Image source={{ uri: r.image_url }} style={styles.thumb} /> : (
                    <View style={[styles.thumb, styles.thumbEmpty, { backgroundColor: theme.surface }]}><Text style={{ fontSize: 20 }}>🐾</Text></View>
                  )}
                  <View style={{ flex: 1 }}>
                    <View style={styles.badgeRow}>
                      <Text style={[styles.reportNum, { color: theme.text }]}>{r.report_number}</Text>
                      {r.distance_km != null && <Text style={[styles.distance, { color: theme.primary }]}>{formatDistance(r.distance_km)}</Text>}
                    </View>
                    <View style={[styles.badgeRow, { justifyContent: 'flex-start', gap: 6, marginTop: 4 }]}>
                      <Badge status={r.status} />
                      {r.urgency && <Badge status={r.urgency} />}
                    </View>
                    <Text style={[styles.reportDesc, { color: theme.text }]} numberOfLines={2}>
                      {[r.species, r.animal_condition, r.description].filter(Boolean).join(' — ') || 'No description'}
                    </Text>
                    {r.address && <Text style={[styles.reportAddr, { color: theme.textSecondary }]} numberOfLines={1}>📍 {r.address}</Text>}
                    <Text style={[styles.reportAddr, { color: theme.textSecondary }]} numberOfLines={1}>
                      👤 {r.reporter?.name || 'Unknown'} · 🕒 {timeAgo(r.created_at)}
                    </Text>
                    <Text style={[styles.reportAddr, { color: mineCase ? theme.primary : theme.textSecondary }]}>
                      🤝 {r.assignee?.name ? (mineCase ? 'You' : r.assignee.name) : 'Unassigned'}
                    </Text>
                  </View>
                </View>
              </TouchableOpacity>

              <View style={styles.btnRow}>
                {!isAdmin && open && !r.assigned_to && (
                  <Button title="🙋 Accept" size="sm" onPress={() => accept(r)} loading={busyId === r.id} style={styles.btn} />
                )}
                {isAdmin && open && (
                  <Button title="👥 Assign" size="sm" onPress={() => openAssign(r)} loading={busyId === r.id} style={styles.btn} />
                )}
                {canEdit(r) && r.status !== 'closed' && (
                  <Button title="🔄 Status" size="sm" variant="secondary" onPress={() => setAction({ report: r, mode: 'status' })} style={styles.btn} />
                )}
                <Button title="📝 Note" size="sm" variant="secondary" onPress={() => setAction({ report: r, mode: 'note' })} style={styles.btn} />
                <Button title="🗺️ Map" size="sm" variant="secondary" onPress={() => openInMaps(r)} style={styles.btn} />
              </View>
            </Card>
          );
        })}
      </ScrollView>

      <ReportActionModal
        visible={!!action}
        report={action?.report}
        mode={action?.mode}
        onClose={() => setAction(null)}
        onDone={() => load()}
      />

      <Modal visible={!!assignFor} transparent animationType="fade" onRequestClose={() => setAssignFor(null)}>
        <TouchableOpacity style={styles.backdrop} activeOpacity={1} onPress={() => setAssignFor(null)}>
          <View style={[styles.assignSheet, { backgroundColor: theme.card }]} onStartShouldSetResponder={() => true}>
            <Text style={[styles.section, { color: theme.text }]}>👥 Assign {assignFor?.report_number}</Text>
            {!rescuers ? <ActivityIndicator color={theme.primary} /> : rescuers.length === 0 ? (
              <Text style={{ color: theme.textSecondary }}>No NGO rescuers registered yet.</Text>
            ) : (
              <ScrollView style={{ maxHeight: 360 }}>
                {rescuers.map((n) => (
                  <TouchableOpacity key={n.id} onPress={() => assignTo(n)} style={[styles.rescuerRow, { borderColor: theme.border }]}>
                    <Text style={{ color: theme.text, fontWeight: '700' }}>
                      {n.name}{assignFor?.assigned_to === n.id ? '  (current)' : ''}
                    </Text>
                    <Text style={{ color: theme.textSecondary, fontSize: 12 }}>{n.email}</Text>
                  </TouchableOpacity>
                ))}
              </ScrollView>
            )}
          </View>
        </TouchableOpacity>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { padding: 20, paddingTop: 60, paddingBottom: 40 },
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 20 },
  role: { fontSize: 13, fontWeight: '700' },
  name: { fontSize: 22, fontWeight: '800' },
  statsRow: { flexDirection: 'row', gap: 10, marginBottom: 8 },
  statCard: { alignItems: 'center', paddingVertical: 16 },
  statEmoji: { fontSize: 22, marginBottom: 4 },
  statNum: { fontSize: 20, fontWeight: '800' },
  statLabel: { fontSize: 11, marginTop: 2 },
  mine: { fontSize: 13, fontWeight: '700', marginBottom: 16 },
  actionsRow: { flexDirection: 'row', gap: 12, marginBottom: 20 },
  actionBtn: { flex: 1, padding: 16, borderRadius: 16, alignItems: 'center' },
  actionEmoji: { fontSize: 28, marginBottom: 8 },
  actionLabel: { fontSize: 13, fontWeight: '700', color: '#0f172a' },
  section: { fontSize: 17, fontWeight: '700', marginBottom: 12 },
  chipRow: { gap: 8, paddingBottom: 10 },
  chip: { borderWidth: 1.5, borderRadius: 20, paddingVertical: 6, paddingHorizontal: 12 },
  chipText: { fontSize: 12, fontWeight: '600' },
  locLine: { marginBottom: 8 },
  locText: { fontSize: 12 },
  reportCard: { marginBottom: 8 },
  cardTop: { flexDirection: 'row', gap: 12 },
  thumb: { width: 64, height: 64, borderRadius: 12 },
  thumbEmpty: { alignItems: 'center', justifyContent: 'center' },
  badgeRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  reportNum: { fontSize: 14, fontWeight: '800' },
  distance: { fontSize: 12, fontWeight: '700' },
  reportDesc: { fontSize: 13, marginTop: 6, lineHeight: 18 },
  reportAddr: { fontSize: 11, marginTop: 3 },
  btnRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 12 },
  btn: { flexGrow: 1 },
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', justifyContent: 'center', padding: 24 },
  assignSheet: { borderRadius: 20, padding: 20 },
  rescuerRow: { paddingVertical: 12, borderBottomWidth: 1 },
});
