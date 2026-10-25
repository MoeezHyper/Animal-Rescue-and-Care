import React, { useEffect, useState } from "react";
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  TouchableOpacity,
  RefreshControl,
} from "react-native";
import { useTheme } from "../../context/ThemeContext";
import { useAuth } from "../../context/AuthContext";
import { donationApi, reportApi } from "../../api/index";
import { Card } from "../../components/Card";
import { Badge } from "../../components/Badge";

export default function AdminDashboardScreen({ navigation }) {
  const { theme } = useTheme();
  const { user, logout } = useAuth();
  const [stats, setStats] = useState({ users: 0, reports: 0, donations: 0 });
  const [donStats, setDonStats] = useState(null);
  const [reports, setReports] = useState([]);
  const [reportTotal, setReportTotal] = useState(0);
  const [refreshing, setRefreshing] = useState(false);

  useEffect(() => {
    load();
  }, []);

  const load = async () => {
    try {
      const [donRes, repRes] = await Promise.all([
        donationApi.getStats(),
        reportApi.getAll({ sort: "newest", limit: 5 }),
      ]);
      setDonStats(donRes.data.stats);
      setReports(repRes.data.reports || []);
      setReportTotal(repRes.data.total ?? (repRes.data.reports || []).length);
    } catch (e) {}
  };

  const onRefresh = async () => {
    setRefreshing(true);
    await load();
    setRefreshing(false);
  };

  const ADMIN_ACTIONS = [
    { emoji: "🏥", label: "Health Overview", screen: "HealthOverview" },
    { emoji: "🐾", label: "Pet Health", screen: "PetHealth" },
    { emoji: "📊", label: "Rescue Cases", screen: "RescueCoordination" },
    { emoji: "💰", label: "Donations", screen: "Donation" },
    { emoji: "🏠", label: "Adoptions", screen: "Adoption" },
    { emoji: "🩺", label: "Appointments", screen: "Appointments" },
  ];

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: theme.background }}
      contentContainerStyle={styles.container}
      refreshControl={
        <RefreshControl refreshing={refreshing} onRefresh={onRefresh} />
      }
    >
      <View style={styles.header}>
        <View>
          <Text style={[styles.role, { color: theme.primary }]}>🛡️ Admin</Text>
          <Text style={[styles.name, { color: theme.text }]}>
            {user?.user_metadata?.full_name ||
              user?.user_metadata?.name ||
              user?.name}
          </Text>
        </View>
      </View>

      {/* Analytics */}
      <Text style={[styles.section, { color: theme.text }]}>
        Analytics Overview
      </Text>
      <View style={styles.row}>
        <Card style={styles.statCard}>
          <Text style={styles.statEmoji}>💰</Text>
          <Text style={[styles.statNum, { color: theme.text }]}>
            PKR {donStats?.total?.toFixed(0) || 0}
          </Text>
          <Text style={[styles.statLabel, { color: theme.textSecondary }]}>
            Total Donations
          </Text>
        </Card>
        <Card style={styles.statCard}>
          <Text style={styles.statEmoji}>📍</Text>
          <Text style={[styles.statNum, { color: theme.text }]}>
            {reportTotal}
          </Text>
          <Text style={[styles.statLabel, { color: theme.textSecondary }]}>
            Street Reports
          </Text>
        </Card>
        <Card style={styles.statCard}>
          <Text style={styles.statEmoji}>📋</Text>
          <Text style={[styles.statNum, { color: theme.text }]}>
            {donStats?.count || 0}
          </Text>
          <Text style={[styles.statLabel, { color: theme.textSecondary }]}>
            Donors
          </Text>
        </Card>
      </View>

      {/* Quick Actions */}
      <Text style={[styles.section, { color: theme.text }]}>Manage</Text>
      <View style={styles.grid}>
        {ADMIN_ACTIONS.map((a, i) => (
          <View key={i} style={styles.gridItem}>
            <TouchableOpacity
              onPress={() => navigation.navigate(a.screen)}
              style={styles.actionBtn}
              activeOpacity={0.8}
            >
              <Text style={styles.actionEmoji}>{a.emoji}</Text>
              <Text style={[styles.actionLabel, { color: "#0f172a" }]}>
                {a.label}
              </Text>
            </TouchableOpacity>
          </View>
        ))}
      </View>

      {/* Recent Reports */}
      <Text style={[styles.section, { color: theme.text }]}>
        Recent Street Reports
      </Text>
      {reports.slice(0, 5).map((r) => (
        <Card key={r.id} style={styles.reportCard}>
          <TouchableOpacity
            style={{ flex: 1 }}
            onPress={() => navigation.navigate("ReportDetail", { id: r.id })}
          >
            <Text style={[styles.reportNum, { color: theme.text }]}>
              {r.report_number}
            </Text>
            <Text
              style={[styles.reportDesc, { color: theme.textSecondary }]}
              numberOfLines={1}
            >
              {r.description}
            </Text>
          </TouchableOpacity>
          <Badge status={r.status} />
        </Card>
      ))}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { padding: 20, paddingTop: 60, paddingBottom: 40 },
  header: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: 24,
  },
  role: { fontSize: 13, fontWeight: "700" },
  name: { fontSize: 22, fontWeight: "800" },
  section: { fontSize: 17, fontWeight: "700", marginBottom: 12, marginTop: 12 },
  row: { flexDirection: "row", gap: 10, marginBottom: 16 },
  statCard: { flex: 1, alignItems: "center", paddingVertical: 16 },
  statEmoji: { fontSize: 22, marginBottom: 4 },
  statNum: { fontSize: 18, fontWeight: "800" },
  statLabel: { fontSize: 10, marginTop: 2, textAlign: "center" },
  grid: {
    flexDirection: "row",
    flexWrap: "wrap",
    marginHorizontal: -6,
    marginBottom: 16,
  },
  gridItem: { width: "50%", paddingHorizontal: 6, marginBottom: 12 },
  actionBtn: {
    paddingVertical: 18,
    paddingHorizontal: 10,
    borderRadius: 16,
    alignItems: "center",
    justifyContent: "center",
    width: "100%",
    backgroundColor: "#fff",
  },
  actionEmoji: { fontSize: 32, marginBottom: 8 },
  actionLabel: { fontSize: 13, fontWeight: "700" },
  reportCard: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  reportNum: { fontSize: 14, fontWeight: "700" },
  reportDesc: { fontSize: 12, marginTop: 2 },
});
