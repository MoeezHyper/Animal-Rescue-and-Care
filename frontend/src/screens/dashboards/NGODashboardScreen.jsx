import React, { useEffect, useState } from 'react';
import { View, Text, StyleSheet, ScrollView, TouchableOpacity, RefreshControl } from 'react-native';
import { useTheme } from '../../context/ThemeContext';
import { useAuth } from '../../context/AuthContext';
import { reportApi } from '../../api/index';
import { Card } from '../../components/Card';
import { Badge } from '../../components/Badge';

export default function NGODashboardScreen({ navigation }) {
  const { theme } = useTheme();
  const { user, logout } = useAuth();
  const [reports, setReports] = useState([]);
  const [refreshing, setRefreshing] = useState(false);

  useEffect(() => { load(); }, []);
  const load = async () => {
    try {
      const res = await reportApi.getAll();
      setReports(res.data.reports || []);
    } catch (e) {}
  };
  const onRefresh = async () => { setRefreshing(true); await load(); setRefreshing(false); };

  const pending = reports.filter(r => r.status === 'pending').length;
  const inProgress = reports.filter(r => r.status === 'in_progress').length;
  const resolved = reports.filter(r => r.status === 'resolved').length;

  return (
    <ScrollView style={{ flex: 1, backgroundColor: theme.background }} contentContainerStyle={styles.container}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}>
      <View style={styles.header}>
        <View>
          <Text style={[styles.role, { color: '#7c3aed' }]}>🏢 NGO Worker</Text>
          <Text style={[styles.name, { color: theme.text }]}>{user?.name}</Text>
        </View>
        <TouchableOpacity onPress={logout} style={[styles.logoutBtn, { backgroundColor: theme.primaryLight }]}>
          <Text style={[styles.logoutText, { color: theme.primary }]}>Logout</Text>
        </TouchableOpacity>
      </View>

      <View style={styles.statsRow}>
        <Card style={[styles.statCard, { borderLeftColor: '#d97706', borderLeftWidth: 4 }]}>
          <Text style={styles.statEmoji}>⏳</Text>
          <Text style={[styles.statNum, { color: theme.text }]}>{pending}</Text>
          <Text style={[styles.statLabel, { color: theme.textSecondary }]}>Pending</Text>
        </Card>
        <Card style={[styles.statCard, { borderLeftColor: '#2563eb', borderLeftWidth: 4 }]}>
          <Text style={styles.statEmoji}>🔄</Text>
          <Text style={[styles.statNum, { color: theme.text }]}>{inProgress}</Text>
          <Text style={[styles.statLabel, { color: theme.textSecondary }]}>In Progress</Text>
        </Card>
        <Card style={[styles.statCard, { borderLeftColor: '#16a34a', borderLeftWidth: 4 }]}>
          <Text style={styles.statEmoji}>✅</Text>
          <Text style={[styles.statNum, { color: theme.text }]}>{resolved}</Text>
          <Text style={[styles.statLabel, { color: theme.textSecondary }]}>Resolved</Text>
        </Card>
      </View>

      <View style={styles.actionsRow}>
        <TouchableOpacity style={[styles.actionBtn, { backgroundColor: '#fee2e2' }]} onPress={() => navigation.navigate('StreetReport')}>
          <Text style={styles.actionEmoji}>📍</Text>
          <Text style={styles.actionLabel}>All Reports</Text>
        </TouchableOpacity>
        <TouchableOpacity style={[styles.actionBtn, { backgroundColor: '#dbeafe' }]} onPress={() => navigation.navigate('Adoption')}>
          <Text style={styles.actionEmoji}>🏠</Text>
          <Text style={styles.actionLabel}>Adoptions</Text>
        </TouchableOpacity>
      </View>

      <Text style={[styles.section, { color: theme.text }]}>Open Cases</Text>
      {reports.filter(r => r.status !== 'resolved').slice(0, 10).map(r => (
        <Card key={r.id} style={styles.reportCard}>
          <View style={{ flex: 1 }}>
            <Text style={[styles.reportNum, { color: theme.text }]}>{r.report_number}</Text>
            <Text style={[styles.reportDesc, { color: theme.textSecondary }]} numberOfLines={1}>{r.description}</Text>
            <Text style={[styles.reportAddr, { color: theme.textSecondary }]} numberOfLines={1}>📍 {r.address}</Text>
          </View>
          <Badge status={r.status} />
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
  actionsRow: { flexDirection: 'row', gap: 12, marginBottom: 20 },
  actionBtn: { flex: 1, padding: 16, borderRadius: 16, alignItems: 'center' },
  actionEmoji: { fontSize: 28, marginBottom: 8 },
  actionLabel: { fontSize: 13, fontWeight: '700', color: '#0f172a' },
  section: { fontSize: 17, fontWeight: '700', marginBottom: 12 },
  reportCard: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8, gap: 12 },
  reportNum: { fontSize: 14, fontWeight: '700' },
  reportDesc: { fontSize: 12, marginTop: 2 },
  reportAddr: { fontSize: 11, marginTop: 2 },
});
