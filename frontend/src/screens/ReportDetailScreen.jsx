import React, { useCallback, useEffect, useState } from 'react';
import { View, Text, StyleSheet, ScrollView, TouchableOpacity, Image, ActivityIndicator, RefreshControl, Share, Alert, Linking } from 'react-native';
import { useTheme } from '../context/ThemeContext';
import { useAuth } from '../context/AuthContext';
import { reportApi } from '../api/index';
import { Card } from '../components/Card';
import { Button } from '../components/Button';
import { Badge } from '../components/Badge';
import ReportActionModal from '../components/ReportActionModal';
import {
  STATUS_STEPS, STATUS_LABELS, STATUS_EMOJI, hasCoords, openInMaps, formatDateTime,
} from '../utils/streetReports';

// Stepper: closed straight from pending skips the middle steps.
function StatusStepper({ report, theme }) {
  const timelineStatuses = new Set((report.timeline || []).map((t) => t.status).filter(Boolean));
  const skipped = report.status === 'closed' && !timelineStatuses.has('in_progress');
  const steps = skipped ? ['pending', 'closed'] : STATUS_STEPS;
  const current = steps.indexOf(report.status);
  return (
    <View style={styles.stepper}>
      {steps.map((s, i) => {
        const done = i <= current;
        const color = done ? theme.primary : theme.border;
        return (
          <React.Fragment key={s}>
            {i > 0 && <View style={[styles.stepLine, { backgroundColor: i <= current ? theme.primary : theme.border }]} />}
            <View style={styles.step}>
              <View style={[styles.stepDot, { borderColor: color, backgroundColor: done ? theme.primary : 'transparent' }]}>
                <Text style={{ fontSize: 12 }}>{done ? STATUS_EMOJI[s] : ''}</Text>
              </View>
              <Text style={[styles.stepLabel, { color: done ? theme.text : theme.textSecondary, fontWeight: i === current ? '800' : '500' }]}>
                {skipped && s === 'closed' ? 'Closed (invalid)' : STATUS_LABELS[s]}
              </Text>
            </View>
          </React.Fragment>
        );
      })}
    </View>
  );
}

export default function ReportDetailScreen({ route, navigation }) {
  const { theme } = useTheme();
  const { user, role } = useAuth();
  const { id, reportNumber } = route?.params || {};
  const [report, setReport] = useState(route?.params?.report || null);
  const [loading, setLoading] = useState(!report?.timeline);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState(null);
  const [modal, setModal] = useState(null); // 'status' | 'note' | null
  const [accepting, setAccepting] = useState(false);

  const staff = role === 'ngo' || role === 'admin';
  const isReporter = report && user?.id && report.reporter_id === user.id;
  const canEditStatus = staff && report && (role === 'admin' || !report.assigned_to || report.assigned_to === user?.id);
  const canAccept = role === 'ngo' && report && !report.assigned_to && ['pending', 'in_progress'].includes(report.status);
  const canNote = report && (staff || isReporter);

  const load = useCallback(async () => {
    try {
      setError(null);
      const res = id || report?.id
        ? await reportApi.getOne(id || report.id)
        : await reportApi.track(reportNumber);
      setReport(res.data.report);
    } catch (err) {
      setError(err.status === 404 ? 'Report not found, or you do not have access to it.' : err.message);
    } finally {
      setLoading(false);
    }
  }, [id, reportNumber, report?.id]);

  useEffect(() => { load(); }, [id, reportNumber]); // eslint-disable-line react-hooks/exhaustive-deps

  const onRefresh = async () => { setRefreshing(true); await load(); setRefreshing(false); };

  const share = () => Share.share({
    message: `Street animal report ${report.report_number}${report.species ? ` (${report.species})` : ''} — status: ${STATUS_LABELS[report.status]}.${hasCoords(report) ? `\nLocation: https://www.google.com/maps/search/?api=1&query=${report.latitude},${report.longitude}` : ''}`,
  }).catch(() => {});

  const accept = async () => {
    setAccepting(true);
    try {
      const res = await reportApi.assign(report.id);
      setReport(res.data.report);
    } catch (err) {
      Alert.alert('Could not accept case', err.message);
    } finally { setAccepting(false); }
  };

  const goBack = () => (navigation.canGoBack() ? navigation.goBack() : navigation.navigate('Dashboard'));

  if (loading) {
    return (
      <View style={[styles.center, { backgroundColor: theme.background }]}>
        <ActivityIndicator color={theme.primary} size="large" />
      </View>
    );
  }

  if (!report || (error && !report)) {
    return (
      <View style={[styles.center, { backgroundColor: theme.background, padding: 24 }]}>
        <Text style={{ fontSize: 40 }}>🔍</Text>
        <Text style={[styles.errorText, { color: theme.text }]}>{error || 'Report not found'}</Text>
        <Button title="← Go Back" variant="secondary" onPress={goBack} style={{ marginTop: 16 }} />
      </View>
    );
  }

  const timeline = report.timeline || [];

  return (
    <View style={{ flex: 1, backgroundColor: theme.background }}>
      <ScrollView
        contentContainerStyle={styles.container}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
      >
        <TouchableOpacity onPress={goBack} style={styles.back}>
          <Text style={[styles.backText, { color: theme.primary }]}>← Back</Text>
        </TouchableOpacity>

        <View style={styles.titleRow}>
          <View style={{ flex: 1 }}>
            <Text style={[styles.caption, { color: theme.textSecondary }]}>REPORT ID</Text>
            <Text style={[styles.title, { color: theme.text }]} selectable>🐾 {report.report_number}</Text>
          </View>
          <TouchableOpacity onPress={share} style={[styles.shareBtn, { backgroundColor: theme.primaryLight }]}>
            <Text style={{ color: theme.primary, fontWeight: '700' }}>📤 Share</Text>
          </TouchableOpacity>
        </View>
        <View style={styles.badges}>
          <Badge status={report.status} />
          {report.urgency && <Badge status={report.urgency} label={`${report.urgency.toUpperCase()} URGENCY`} />}
        </View>
        {error && <Text style={[styles.inlineError, { color: theme.error }]}>{error}</Text>}

        {report.image_url ? (
          <Image source={{ uri: report.image_url }} style={styles.photo} resizeMode="cover" />
        ) : (
          <View style={[styles.photo, styles.noPhoto, { backgroundColor: theme.surface, borderColor: theme.border }]}>
            <Text style={{ fontSize: 36 }}>📷</Text>
            <Text style={{ color: theme.textSecondary, fontSize: 12 }}>No photo attached</Text>
          </View>
        )}

        <Card>
          <Text style={[styles.cardTitle, { color: theme.text }]}>📊 Case Status</Text>
          <StatusStepper report={report} theme={theme} />
          <Text style={[styles.meta, { color: theme.textSecondary }]}>
            Reported {formatDateTime(report.created_at)}
            {report.updated_at && report.updated_at !== report.created_at ? ` · Updated ${formatDateTime(report.updated_at)}` : ''}
          </Text>
        </Card>

        <Card>
          <Text style={[styles.cardTitle, { color: theme.text }]}>🐕 Animal</Text>
          {report.species && <Row label="Species" value={report.species} theme={theme} />}
          {report.animal_condition && <Row label="Condition" value={report.animal_condition} theme={theme} />}
          {report.description && <Row label="Description" value={report.description} theme={theme} />}
        </Card>

        <Card>
          <Text style={[styles.cardTitle, { color: theme.text }]}>📍 Location</Text>
          {report.address && <Row label="Address" value={report.address} theme={theme} />}
          {hasCoords(report) && (
            <Row label="Coordinates" value={`${Number(report.latitude).toFixed(6)}, ${Number(report.longitude).toFixed(6)}`} theme={theme} />
          )}
          <Button title="🗺️ Open in Google Maps" variant="secondary" onPress={() => openInMaps(report)} style={{ marginTop: 8 }} />
        </Card>

        <Card>
          <Text style={[styles.cardTitle, { color: theme.text }]}>🤝 Rescue Coordination</Text>
          <Row label="Rescuer" value={report.assignee?.name || 'Not yet assigned'} theme={theme} />
          {report.reporter && (staff || role === 'vet') && (
            <View style={styles.row}>
              <Text style={[styles.rowLabel, { color: theme.textSecondary }]}>Reporter</Text>
              <TouchableOpacity
                disabled={!report.reporter.email}
                onPress={() => Linking.openURL(`mailto:${report.reporter.email}?subject=${encodeURIComponent(`Report ${report.report_number}`)}`).catch(() => {})}
              >
                <Text style={[styles.rowValue, { color: theme.text }]}>{report.reporter.name}</Text>
                {report.reporter.email && <Text style={[styles.link, { color: theme.primary }]}>✉️ {report.reporter.email}</Text>}
              </TouchableOpacity>
            </View>
          )}
          {canAccept && <Button title="🙋 Accept Case" onPress={accept} loading={accepting} style={{ marginTop: 10 }} />}
          {canEditStatus && report.status !== 'closed' && (
            <Button title="🔄 Update Status" variant="secondary" onPress={() => setModal('status')} style={{ marginTop: 10 }} />
          )}
          {canNote && (
            <Button title="📝 Add Note" variant="secondary" onPress={() => setModal('note')} style={{ marginTop: 10 }} />
          )}
        </Card>

        <Card>
          <Text style={[styles.cardTitle, { color: theme.text }]}>🕒 Timeline</Text>
          {timeline.length === 0 && <Text style={{ color: theme.textSecondary, fontSize: 13 }}>No updates yet.</Text>}
          {timeline.map((t, i) => (
            <View key={t.id} style={styles.tlRow}>
              <View style={styles.tlRail}>
                <View style={[styles.tlDot, { backgroundColor: t.status ? theme.primary : theme.textSecondary }]} />
                {i < timeline.length - 1 && <View style={[styles.tlLine, { backgroundColor: theme.border }]} />}
              </View>
              <View style={{ flex: 1, paddingBottom: 14 }}>
                <View style={styles.tlHead}>
                  {t.status ? <Badge status={t.status} /> : <Text style={[styles.noteTag, { color: theme.textSecondary }]}>📝 NOTE</Text>}
                  <Text style={[styles.tlTime, { color: theme.textSecondary }]}>{formatDateTime(t.created_at)}</Text>
                </View>
                {t.note && <Text style={[styles.tlNote, { color: theme.text }]}>{t.note}</Text>}
                {t.user?.name && (
                  <Text style={[styles.tlBy, { color: theme.textSecondary }]}>
                    by {t.user.name}{t.user.role && t.user.role !== 'user' ? ` (${t.user.role.toUpperCase()})` : ''}
                  </Text>
                )}
              </View>
            </View>
          ))}
        </Card>
      </ScrollView>

      <ReportActionModal
        visible={!!modal}
        mode={modal || 'status'}
        report={report}
        onClose={() => setModal(null)}
        onDone={(updated) => (updated ? setReport(updated) : load())}
      />
    </View>
  );
}

function Row({ label, value, theme }) {
  return (
    <View style={styles.row}>
      <Text style={[styles.rowLabel, { color: theme.textSecondary }]}>{label}</Text>
      <Text style={[styles.rowValue, { color: theme.text }]} selectable>{value}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { padding: 20, paddingTop: 56, paddingBottom: 40 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  errorText: { fontSize: 15, fontWeight: '600', textAlign: 'center', marginTop: 10 },
  inlineError: { fontSize: 12, marginBottom: 8 },
  back: { marginBottom: 12 },
  backText: { fontSize: 15, fontWeight: '700' },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  caption: { fontSize: 11, fontWeight: '700', letterSpacing: 1 },
  title: { fontSize: 22, fontWeight: '800' },
  shareBtn: { paddingHorizontal: 12, paddingVertical: 8, borderRadius: 12 },
  badges: { flexDirection: 'row', gap: 8, marginTop: 10, marginBottom: 14 },
  photo: { width: '100%', height: 220, borderRadius: 16, marginBottom: 14 },
  noPhoto: { alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderStyle: 'dashed' },
  cardTitle: { fontSize: 16, fontWeight: '700', marginBottom: 12 },
  meta: { fontSize: 11, marginTop: 12 },
  row: { marginBottom: 10 },
  rowLabel: { fontSize: 11, fontWeight: '700', textTransform: 'uppercase', letterSpacing: 0.5, marginBottom: 2 },
  rowValue: { fontSize: 14, lineHeight: 20 },
  link: { fontSize: 13, marginTop: 2, fontWeight: '600' },
  stepper: { flexDirection: 'row', alignItems: 'flex-start' },
  step: { alignItems: 'center', width: 64 },
  stepDot: { width: 28, height: 28, borderRadius: 14, borderWidth: 2, alignItems: 'center', justifyContent: 'center' },
  stepLine: { flex: 1, height: 2, marginTop: 13 },
  stepLabel: { fontSize: 10, marginTop: 6, textAlign: 'center' },
  tlRow: { flexDirection: 'row' },
  tlRail: { width: 20, alignItems: 'center' },
  tlDot: { width: 10, height: 10, borderRadius: 5, marginTop: 6 },
  tlLine: { width: 2, flex: 1, marginTop: 2 },
  tlHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  tlTime: { fontSize: 11 },
  tlNote: { fontSize: 13, lineHeight: 19, marginTop: 6 },
  tlBy: { fontSize: 11, marginTop: 3 },
  noteTag: { fontSize: 11, fontWeight: '700' },
});
