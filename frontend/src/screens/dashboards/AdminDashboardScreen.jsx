import React, { useCallback, useEffect, useRef, useState } from "react";
import { View, Text, StyleSheet } from "react-native";
import { useFocusEffect } from "@react-navigation/native";
import { Ionicons } from "@expo/vector-icons";
import { useTheme } from "../../context/ThemeContext";
import { useAuth } from "../../context/AuthContext";
import { donationApi, reportApi } from "../../api/index";
import { getErrorMessage } from "../../api/axiosClient";
import {
  Screen,
  Card,
  Badge,
  StatCard,
  SectionTitle,
  EmptyState,
  ErrorState,
  Skeleton,
  SkeletonList,
} from "../../ui";
import { DashboardHero, QuickActionTile, greetingFor } from "./DashboardKit";
import { NotificationBell } from "../../components/NotificationBell";

const ADMIN_ACTIONS = [
  { icon: "analytics-outline", tone: "sky", label: "Health Overview", caption: "AI health trends", screen: "HealthOverview" },
  { icon: "heart-circle-outline", tone: "mint", label: "Pet Health", caption: "Pets & checks", screen: "PetHealth" },
  { icon: "megaphone-outline", tone: "rose", label: "Rescue Cases", caption: "Coordinate rescues", screen: "RescueCoordination" },
  { icon: "gift-outline", tone: "peach", label: "Donations", caption: "Campaigns & gifts", screen: "DonationManage" },
  { icon: "home-outline", tone: "lavender", label: "Adoptions", caption: "Listings", screen: "Adoption" },
  { icon: "calendar-outline", tone: "butter", label: "Appointments", caption: "Vet bookings", screen: "Appointments" },
];

export default function AdminDashboardScreen({ navigation }) {
  const { theme, type, radius } = useTheme();
  const { user } = useAuth();
  const [donStats, setDonStats] = useState(null);
  const [reports, setReports] = useState([]);
  const [reportTotal, setReportTotal] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState(null);
  const [loaded, setLoaded] = useState(false); // UI only (skeletons + count-up)
  const mountedRef = useRef(true);

  // allSettled: one failing endpoint shouldn't blank the other section.
  const load = useCallback(async () => {
    const [donRes, repRes] = await Promise.allSettled([
      donationApi.getStats(),
      reportApi.getAll({ sort: "newest", limit: 5 }),
    ]);
    if (!mountedRef.current) return;
    if (donRes.status === "fulfilled") setDonStats(donRes.value?.data?.stats || null);
    if (repRes.status === "fulfilled") {
      const list = repRes.value?.data?.reports || [];
      setReports(list);
      setReportTotal(repRes.value?.data?.total ?? list.length);
    }
    const failed = [donRes, repRes].find((r) => r.status === "rejected");
    setError(failed ? getErrorMessage(failed.reason, "Couldn't load the dashboard.") : null);
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Home tab stays mounted: reload whenever it's shown again, so cases
  // accepted / resolved and donations made elsewhere are reflected here
  // (it used to load only once per session).
  useFocusEffect(
    useCallback(() => {
      load().finally(() => {
        if (mountedRef.current) setLoaded(true);
      });
    }, [load]),
  );

  const onRefresh = async () => {
    if (refreshing) return;
    setRefreshing(true);
    try {
      await load();
    } finally {
      if (mountedRef.current) setRefreshing(false);
    }
  };

  const name = user?.user_metadata?.full_name || user?.user_metadata?.name || user?.name;
  const greeting = greetingFor();
  const rose = theme.pastel.rose;
  const donorCount = Number(donStats?.donor_count ?? donStats?.count ?? 0) || 0;

  return (
    <Screen refreshing={refreshing} onRefresh={onRefresh} pattern>
      <DashboardHero
        kicker={`${greeting.text} ${greeting.emoji}`}
        title={name}
        subtitle="Here's how the rescue network is doing."
        mascot="paw"
        badge={{ icon: "shield-checkmark", label: "Admin" }}
        action={<NotificationBell />}
      />

      {error ? (
        <ErrorState compact message={error} onRetry={onRefresh} retrying={refreshing} />
      ) : null}

      {/* Analytics */}
      <SectionTitle title="Analytics Overview" icon="stats-chart-outline" />
      {loaded ? (
        <View style={styles.row}>
          <StatCard
            value={`PKR ${Math.round(Number(donStats?.total) || 0)}`}
            label="Total Donations"
            icon="cash-outline"
            tone="peach"
            index={0}
            accessibilityLabel={`Total Donations: PKR ${Math.round(Number(donStats?.total) || 0)}`}
          />
          <StatCard value={reportTotal} label="Street Reports" icon="megaphone-outline" tone="rose" countUp index={1} />
          <StatCard value={donorCount} label="Donors" icon="people-outline" tone="mint" countUp index={2} />
        </View>
      ) : (
        <View style={styles.row}>
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} height={112} radius={radius.lg} style={styles.statSkeleton} />
          ))}
        </View>
      )}

      {/* Quick Actions */}
      <SectionTitle title="Manage" icon="grid-outline" subtitle="Jump into any area of the platform" />
      <View style={styles.grid}>
        {ADMIN_ACTIONS.map((a, i) => (
          <QuickActionTile
            key={a.screen}
            layout="row"
            icon={a.icon}
            tone={a.tone}
            label={a.label}
            caption={a.caption}
            index={i}
            onPress={() => navigation.navigate(a.screen)}
            style={styles.gridItem}
          />
        ))}
      </View>

      {/* Recent Reports */}
      <SectionTitle title="Recent Street Reports" icon="paw-outline" />
      {!loaded ? (
        <SkeletonList count={3} />
      ) : reports.length === 0 && !error ? (
        <EmptyState
          compact
          mascot="cat"
          title="No street reports yet"
          message="Nothing reported — the streets are paws-itively calm."
        />
      ) : (
        reports.slice(0, 5).map((r, i) => (
          <Card
            key={r.id}
            index={i}
            onPress={() => navigation.navigate("ReportDetail", { id: r.id })}
            accessibilityLabel={`Open report ${r.report_number}`}
          >
            <View style={styles.reportRow}>
              <View style={[styles.reportIcon, { backgroundColor: rose.bg, borderRadius: radius.md }]}>
                <Ionicons name="location" size={20} color={rose.fg} />
              </View>
              <View style={styles.flex}>
                <Text style={[type.title, { color: theme.text }]} numberOfLines={1}>
                  {r.report_number}
                </Text>
                <Text style={[type.small, { color: theme.textSecondary }]} numberOfLines={1}>
                  {r.description}
                </Text>
              </View>
              <Badge status={r.status} size="sm" />
            </View>
          </Card>
        ))
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  row: { flexDirection: "row", gap: 10 },
  statSkeleton: { flex: 1, marginVertical: 6 },
  grid: { flexDirection: "row", flexWrap: "wrap", marginHorizontal: -5 },
  gridItem: { width: "50%", padding: 5 },
  reportRow: { flexDirection: "row", alignItems: "center", gap: 12 },
  reportIcon: { width: 42, height: 42, alignItems: "center", justifyContent: "center" },
});
