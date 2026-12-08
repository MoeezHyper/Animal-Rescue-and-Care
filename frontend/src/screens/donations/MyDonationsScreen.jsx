import React, { useCallback, useState } from "react";
import { View, Text, StyleSheet, FlatList, RefreshControl } from "react-native";
import { useFocusEffect } from "@react-navigation/native";
import { Ionicons } from "@expo/vector-icons";
import { useTheme } from "../../context/ThemeContext";
import { donationApi } from "../../api/index";
import {
  Screen,
  ScreenHeader,
  Card,
  Badge,
  StatCard,
  SectionTitle,
  EmptyState,
  ErrorState,
  SkeletonList,
  Skeleton,
  useScreenPadding,
} from "../../ui";
import { formatRs, formatDate, methodLabel } from "../../utils/donationFormat";
import { errorMessage, useMountedRef } from "../../utils/screenHelpers";

// Icon bubble per donation status.
const STATUS_ICON = {
  completed: { icon: "heart", tone: "mint" },
  failed: { icon: "close", tone: "rose" },
  pending: { icon: "time-outline", tone: "butter" },
  refunded: { icon: "return-down-back", tone: "sky" },
};

export default function MyDonationsScreen({ navigation }) {
  const { theme, type, radius, space } = useTheme();
  const pad = useScreenPadding();
  const [donations, setDonations] = useState([]);
  const [totals, setTotals] = useState(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState(null);
  const mounted = useMountedRef();

  const load = useCallback(async () => {
    setError(null);
    try {
      const res = await donationApi.getMine();
      if (!mounted.current) return;
      setDonations(res.data.donations || []);
      setTotals(res.data.totals || null);
    } catch (e) {
      if (mounted.current) setError(errorMessage(e, "Could not load your donations."));
    } finally {
      if (mounted.current) setLoading(false);
    }
  }, [mounted]);

  useFocusEffect(useCallback(() => { load(); }, [load]));

  const onRefresh = async () => {
    setRefreshing(true);
    await load();
    if (mounted.current) setRefreshing(false);
  };

  const title = (
    <ScreenHeader title="My donations" emoji="🧾" tone="peach" subtitle="Every gift here helped a tail wag a little harder." />
  );

  if (loading) {
    return (
      <Screen>
        {title}
        <View style={styles.statsRow} accessibilityLabel="Loading your donations">
          <Skeleton height={104} radius={radius.lg} style={styles.flex} />
          <Skeleton height={104} radius={radius.lg} style={styles.flex} />
          <Skeleton height={104} radius={radius.lg} style={styles.flex} />
        </View>
        <SkeletonList count={4} style={{ marginTop: space.lg }} />
      </Screen>
    );
  }

  const asNumber = (v) => (typeof v === "number" ? v : Number(v) || 0);

  const header = (
    <View>
      {title}
      {!!totals && (
        <View style={styles.statsRow}>
          <StatCard index={0} value={formatRs(totals.total_donated)} label="Total given" icon="heart" tone="peach" />
          <StatCard index={1} value={asNumber(totals.completed_count)} label="Donations" icon="receipt-outline" tone="mint" countUp />
          <StatCard index={2} value={asNumber(totals.causes_supported)} label="Causes" icon="paw" tone="sky" countUp />
        </View>
      )}
      {error ? <ErrorState message={error} onRetry={() => { setLoading(true); load(); }} /> : null}
      {!error && donations.length > 0 ? <SectionTitle title="History" icon="time-outline" /> : null}
    </View>
  );

  return (
    <Screen scroll={false} padded={false} edges={[]}>
      <FlatList
        style={styles.flex}
        contentContainerStyle={pad}
        data={donations}
        keyExtractor={(d, i) => String(d.id ?? i)}
        ListHeaderComponent={header}
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={onRefresh}
            tintColor={theme.primary}
            colors={[theme.primary]}
            progressBackgroundColor={theme.surface}
            progressViewOffset={pad.paddingTop}
          />
        }
        ListEmptyComponent={error ? null : (
          <EmptyState
            mascot="heart"
            tone="peach"
            title="No donations yet"
            message="You haven't donated yet. Every rupee helps an animal in need."
            action={{ label: "Donate now", icon: "heart", onPress: () => navigation.navigate("Donation") }}
          />
        )}
        renderItem={({ item: d, index }) => {
          const s = STATUS_ICON[d.status] || { icon: "ellipse-outline", tone: "sky" };
          const p = theme.pastel[s.tone];
          const forWhat = d.campaign?.title || d.purpose || "General fund";
          return (
            <Card
              index={index}
              onPress={() => navigation.navigate("DonationReceipt", { donationId: d.id })}
              accessibilityLabel={`${forWhat}, ${formatRs(d.amount)}, ${d.status}`}
              style={styles.item}
            >
              <View style={[styles.bubble, { backgroundColor: p.bg }]}>
                <Ionicons name={s.icon} size={18} color={p.fg} />
              </View>
              <View style={styles.flex}>
                <Text style={[type.title, { color: theme.text }]} numberOfLines={1}>{forWhat}</Text>
                <Text style={[type.caption, { color: theme.textSecondary, marginTop: 2 }]}>
                  {formatDate(d.completed_at || d.created_at)} · {methodLabel(d.payment_method, d.card_last4)}
                </Text>
                {d.receipt_number ? (
                  <View style={styles.metaRow}>
                    <Text style={[type.caption, { color: theme.textMuted }]}>{d.receipt_number}</Text>
                    {d.is_anonymous ? (
                      <>
                        <Ionicons name="eye-off-outline" size={12} color={theme.textMuted} />
                        <Text style={[type.caption, { color: theme.textMuted }]}>anonymous</Text>
                      </>
                    ) : null}
                  </View>
                ) : null}
                {d.status === "failed" && d.failure_reason ? <Text style={[type.caption, { color: theme.error, marginTop: 2 }]}>{d.failure_reason}</Text> : null}
              </View>
              <View style={styles.right}>
                <Text style={[type.bodyStrong, { color: d.status === "completed" ? theme.primary : theme.textSecondary }]}>{formatRs(d.amount)}</Text>
                <Badge status={d.status} size="sm" />
              </View>
            </Card>
          );
        }}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  statsRow: { flexDirection: "row", gap: 10, marginBottom: 4 },
  item: { flexDirection: "row", alignItems: "center", gap: 12 },
  bubble: { width: 40, height: 40, borderRadius: 20, alignItems: "center", justifyContent: "center" },
  metaRow: { flexDirection: "row", alignItems: "center", gap: 4, marginTop: 2 },
  right: { alignItems: "flex-end", gap: 6 },
});
