import React, { useEffect, useRef, useState } from "react";
import { View, Text, StyleSheet } from "react-native";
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
  ErrorState,
  Skeleton,
  SkeletonList,
} from "../../ui";
import { DashboardHero, QuickActionTile, greetingFor } from "./DashboardKit";
import { NotificationBell } from "../../components/NotificationBell";
import { formatRs } from "../../utils/donationFormat";
import { useRegion } from "../../hooks/useRegion";
import { useCachedQuery } from "../../hooks/useCachedQuery";
import { useStaleErrorToast } from "../../hooks/useStaleErrorToast";
import { qk, TTL } from "../../utils/queryKeys";
import { reportSubject } from "../../utils/streetReports";

const EMPTY_LIST = [];

const ADMIN_ACTIONS = [
  { icon: "analytics-outline", tone: "sky", label: "Health overview", caption: "AI health trends", screen: "HealthOverview" },
  { icon: "heart-circle-outline", tone: "mint", label: "My pets", caption: "Your pets and health checks", screen: "PetHealth" },
  { icon: "megaphone-outline", tone: "rose", label: "Rescue cases", caption: "Street reports", screen: "RescueCoordination" },
  { icon: "gift-outline", tone: "peach", label: "Donations", caption: "Manage donations", screen: "DonationManage" },
  { icon: "home-outline", tone: "lavender", label: "Adoptions", caption: "Listings", screen: "Adoption" },
  { icon: "calendar-outline", tone: "butter", label: "All appointments", caption: "Vet bookings", screen: "Appointments" },
];

// The street report count and "See all" open every case, not only the open ones.
const ALL_REPORTS = { status: "" };

export default function AdminDashboardScreen({ navigation }) {
  const { theme, type, radius } = useTheme();
  const { user, role } = useAuth();
  useRegion(); // re-render money after a currency change
  const [refreshing, setRefreshing] = useState(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Both sections come from the shared cache: shown instantly on return to
  // Home, refetched on focus when stale and right after any report / donation
  // change (invalidateReportQueries / invalidateDonationQueries). Separate
  // queries, so one failing endpoint doesn't blank the other section.
  const statsQ = useCachedQuery(
    qk.donationStats(role),
    () => donationApi.getStats().then((res) => res?.data?.stats || null),
    { ttl: TTL.staffStats },
  );
  const latestQ = useCachedQuery(
    qk.reportsLatest(role),
    () =>
      reportApi.getAll({ sort: "newest", limit: 5 }).then((res) => {
        const list = res?.data?.reports || [];
        return { reports: list, total: res?.data?.total ?? list.length };
      }),
    { ttl: TTL.reports },
  );

  const donStats = statsQ.data || null;
  const reports = latestQ.data?.reports || EMPTY_LIST;
  const reportTotal = latestQ.data?.total ?? 0;
  // UI only (skeletons + count-up): both requests have answered once.
  const loaded = (statsQ.hasData || !!statsQ.error) && (latestQ.hasData || !!latestQ.error);
  // A section with nothing to show gets the banner; a failed refresh of
  // cached data keeps it on screen and toasts once instead.
  const blockingError = (!statsQ.hasData && statsQ.error) || (!latestQ.hasData && latestQ.error) || null;
  const error = blockingError ? getErrorMessage(blockingError, "Couldn't load the dashboard.") : null;
  const staleError = (statsQ.hasData && statsQ.error) || (latestQ.hasData && latestQ.error) || null;
  useStaleErrorToast(staleError, !!staleError);

  const onRefresh = async () => {
    if (refreshing) return;
    setRefreshing(true);
    try {
      await Promise.all([statsQ.refetch(), latestQ.refetch()]);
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
        celebrate="home"
        kicker={`${greeting.text} ${greeting.emoji}`}
        title={name}
        subtitle="Your rescue network today"
        mascot="paw"
        badge={{ icon: "shield-checkmark", label: "Admin" }}
        action={<NotificationBell />}
      />

      {error ? (
        <ErrorState compact message={error} onRetry={onRefresh} retrying={refreshing} />
      ) : null}

      {/* Analytics */}
      <SectionTitle title="Analytics overview" />
      {loaded ? (
        <>
          <StatCard
            wide
            value={formatRs(Math.round(Number(donStats?.total) || 0))}
            label="Total donations"
            icon="cash-outline"
            tone="peach"
            index={0}
            onPress={() => navigation.navigate("DonationManage")}
            accessibilityLabel={`Total donations: ${formatRs(Math.round(Number(donStats?.total) || 0))}. Manage donations`}
          />
          <View style={styles.row}>
            <StatCard
              value={reportTotal}
              label="Street reports"
              icon="megaphone-outline"
              tone="rose"
              countUp
              index={1}
              onPress={() => navigation.navigate("RescueCoordination", ALL_REPORTS)}
              accessibilityLabel={`Street reports: ${reportTotal}. See all rescue cases`}
            />
            <StatCard value={donorCount} label="Donors" icon="people-outline" tone="mint" countUp index={2} />
          </View>
        </>
      ) : (
        <>
          <Skeleton height={76} radius={radius.lg} style={styles.statSkeleton} />
          <View style={styles.row}>
            {[0, 1].map((i) => (
              <Skeleton key={i} height={112} radius={radius.lg} style={[styles.statSkeleton, styles.flex]} />
            ))}
          </View>
        </>
      )}

      {/* Quick Actions */}
      <SectionTitle title="Manage" subtitle="Jump into any area of the platform" />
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
      <SectionTitle
        title="Recent street reports"
        actionLabel={reports.length ? "See all" : undefined}
        onAction={() => navigation.navigate("RescueCoordination", ALL_REPORTS)}
      />
      {!loaded ? (
        <SkeletonList count={3} />
      ) : reports.length === 0 && !error ? (
        // A quiet card: the hero above already has the mascot.
        <Card elevated={false}>
          <Text style={[type.title, styles.center, { color: theme.text }]}>No street reports yet</Text>
          <Text style={[type.small, styles.center, { color: theme.textSecondary }]}>New reports will show up here.</Text>
        </Card>
      ) : (
        reports.slice(0, 5).map((r, i) => (
          <Card
            key={r.id}
            index={i}
            onPress={() => navigation.navigate("ReportDetail", { id: r.id })}
            accessibilityLabel={`Open report ${r.report_number}, ${reportSubject(r)}`}
          >
            <View style={styles.reportRow}>
              <View style={[styles.reportIcon, { backgroundColor: rose.bg, borderRadius: radius.md }]}>
                <Ionicons name="location" size={20} color={rose.fg} />
              </View>
              <View style={styles.flex}>
                <Text style={[type.title, { color: theme.text }]} numberOfLines={1}>
                  {reportSubject(r)}
                </Text>
                <Text style={[type.small, { color: theme.textSecondary }]} numberOfLines={1}>
                  {[r.report_number, r.description].filter(Boolean).join(" · ")}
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
  center: { textAlign: "center" },
  row: { flexDirection: "row", gap: 12 },
  statSkeleton: { marginVertical: 6 },
  grid: { flexDirection: "row", flexWrap: "wrap", marginHorizontal: -5 },
  gridItem: { width: "50%", padding: 5 },
  reportRow: { flexDirection: "row", alignItems: "center", gap: 12 },
  reportIcon: { width: 42, height: 42, alignItems: "center", justifyContent: "center" },
});
