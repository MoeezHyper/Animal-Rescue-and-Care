import React, { memo, useCallback } from "react";
import { View, Text, StyleSheet, Platform } from "react-native";
import { RefreshFlatList } from "../../ui/PawRefresh";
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
import { formatRs, formatRsShort, formatDate, methodLabel } from "../../utils/donationFormat";
import { errorMessage } from "../../utils/screenHelpers";
import { useCachedQuery } from "../../hooks/useCachedQuery";
import { qk, TTL } from "../../utils/queryKeys";
import { useRegion } from "../../hooks/useRegion";

// Icon bubble per donation status.
const STATUS_ICON = {
  completed: { icon: "heart", tone: "mint" },
  failed: { icon: "close", tone: "rose" },
  pending: { icon: "time-outline", tone: "butter" },
  refunded: { icon: "return-down-back", tone: "sky" },
};

// One history row; memoised so pull-to-refresh doesn't re-render every card.
const DonationRow = memo(function DonationRow({ donation: d, index, onOpen }) {
  const { theme, type } = useTheme();
  useRegion(); // re-render when the currency changes (Settings > Region)
  const s = STATUS_ICON[d.status] || { icon: "ellipse-outline", tone: "sky" };
  const p = theme.pastel[s.tone];
  const forWhat = d.campaign?.title || d.purpose || "General fund";
  return (
    <Card
      index={index}
      onPress={() => onOpen(d)}
      accessibilityLabel={`${forWhat}, ${formatRs(d.amount)}, ${d.status}`}
      style={styles.item}
    >
      <View style={[styles.bubble, { backgroundColor: p.bg }]}>
        <Ionicons name={s.icon} size={18} color={p.fg} />
      </View>
      <View style={styles.flex}>
        <Text style={[type.title, { color: theme.text }]} numberOfLines={2}>{forWhat}</Text>
        <Text style={[type.caption, { color: theme.textSecondary, marginTop: 2 }]}>
          {formatDate(d.completed_at || d.created_at)} · {methodLabel(d.payment_method, d.card_last4)}
        </Text>
        {d.receipt_number ? (
          <View style={styles.metaRow}>
            <Text style={[type.caption, { color: theme.textMuted }]}>{d.receipt_number}{' '}</Text>
            {d.is_anonymous ? (
              <>
                <Ionicons name="eye-off-outline" size={12} color={theme.textMuted} />
                <Text style={[type.caption, { color: theme.textMuted }]}>anonymous{' '}</Text>
              </>
            ) : null}
          </View>
        ) : null}
        {d.status === "failed" && d.failure_reason ? <Text style={[type.caption, { color: theme.error, marginTop: 2 }]}>{d.failure_reason}</Text> : null}
      </View>
      <View style={styles.right}>
        <Text style={[type.bodyStrong, { color: d.status === "completed" ? theme.primary : theme.textSecondary }]} numberOfLines={1}>{formatRs(d.amount)}{' '}</Text>
        <Badge status={d.status} size="sm" />
      </View>
    </Card>
  );
});

const keyExtractor = (d, i) => String(d.id ?? i);
const EMPTY_LIST = [];

export default function MyDonationsScreen({ navigation }) {
  const { theme, type, radius, space } = useTheme();
  // Re-renders on a currency change; outside Pakistan "rupee" reads oddly.
  const { currency } = useRegion();
  const pad = useScreenPadding();
  // Cached; refetched when stale on focus and right after a new donation.
  const { data, error: loadError, loading, refreshing, refresh } = useCachedQuery(
    qk.myDonations(),
    () => donationApi.getMine().then((res) => ({
      donations: res.data.donations || [],
      totals: res.data.totals || null,
    })),
    { ttl: TTL.donations },
  );
  const donations = data?.donations || EMPTY_LIST;
  const totals = data?.totals || null;
  const error = loadError ? errorMessage(loadError, "Could not load your donations.") : null;
  const onRefresh = refresh;

  const openReceipt = useCallback((d) => navigation.navigate("DonationReceipt", { donationId: d.id }), [navigation]);
  const renderItem = useCallback(
    ({ item, index }) => <DonationRow donation={item} index={index} onOpen={openReceipt} />,
    [openReceipt],
  );

  const title = (
    <ScreenHeader title="My donations" emoji="🧾" tone="peach" subtitle="Every gift helped a tail wag harder" />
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
          <StatCard
            index={0}
            value={formatRsShort(totals.total_donated)}
            label="Total given"
            icon="heart"
            tone="peach"
            accessibilityLabel={`Total given: ${formatRs(totals.total_donated)}`}
          />
          <StatCard index={1} value={asNumber(totals.completed_count)} label="Donations" icon="receipt-outline" tone="mint" countUp />
          <StatCard index={2} value={asNumber(totals.causes_supported)} label="Causes" icon="paw" tone="sky" countUp />
        </View>
      )}
      {error ? <ErrorState message={error} onRetry={refresh} /> : null}
      {!error && donations.length > 0 ? <SectionTitle title="History" icon="time-outline" /> : null}
    </View>
  );

  return (
    <Screen scroll={false} padded={false} edges={[]}>
      <RefreshFlatList
        style={styles.flex}
        contentContainerStyle={pad}
        data={donations}
        keyExtractor={keyExtractor}
        ListHeaderComponent={header}
        showsVerticalScrollIndicator={false}
        refreshing={refreshing}
        onRefresh={onRefresh}
        refreshOffset={pad.paddingTop}
        ListEmptyComponent={error ? null : (
          <EmptyState
            mascot="heart"
            tone="peach"
            title="No donations yet"
            message={`You haven't donated yet. ${currency === 'PKR' ? "Every rupee helps" : "Every bit helps"} an animal in need.`}
            action={{ label: "Donate now", icon: "heart", onPress: () => navigation.navigate("Donation") }}
          />
        )}
        renderItem={renderItem}
        initialNumToRender={10}
        maxToRenderPerBatch={10}
        windowSize={11}
        removeClippedSubviews={Platform.OS === "android"}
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
