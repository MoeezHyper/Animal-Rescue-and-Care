import React, { useCallback, useEffect, useRef, useState } from "react";
import { View, Text, StyleSheet, ScrollView, RefreshControl, KeyboardAvoidingView } from "react-native";
import { useFocusEffect } from "@react-navigation/native";
import { Ionicons } from "@expo/vector-icons";
import Animated, { FadeIn } from "react-native-reanimated";
import { useTheme } from "../../context/ThemeContext";
import { useAuth } from "../../context/AuthContext";
import { donationApi } from "../../api/index";
import {
  Screen,
  ScreenHeader,
  Card,
  Button,
  Input,
  Badge,
  Chip,
  Avatar,
  Divider,
  StatCard,
  SectionTitle,
  EmptyState,
  ErrorState,
  PawLoader,
  SkeletonList,
  AnimatedListItem,
} from "../../ui";
import ProgressBar from "./ProgressBar";
import { CampaignSkeleton, toneForCategory } from "./donationUi";
import { formatRs, formatDate, formatDateTime, methodLabel, isIsoDate, CATEGORY_META } from "../../utils/donationFormat";
import { KEYBOARD_BEHAVIOR, errorMessage, useMountedRef } from "../../utils/screenHelpers";

const TABS = [
  { key: "overview", label: "Overview", icon: "stats-chart-outline" },
  { key: "campaigns", label: "Campaigns", icon: "flag-outline" },
  { key: "donations", label: "Donations", icon: "card-outline" },
  { key: "donors", label: "Donors", icon: "people-outline" },
];
const STATUS_FILTERS = ["", "completed", "failed", "pending", "refunded"];
const PAGE = 20;
const MEDALS = ["🥇", "🥈", "🥉"];
const DATE_ERROR = "Dates must be YYYY-MM-DD.";
// Long campaign titles are shortened so the chip keeps its rounded edge.
const chipTitle = (t) => (t.length > 24 ? `${t.slice(0, 23)}…` : t);

// Admin / NGO: stats, campaigns (create, utilization), donations with filters, donor list.
export default function DonationManageScreen({ navigation }) {
  const { theme, space } = useTheme();
  const { role } = useAuth();
  const [tab, setTab] = useState("overview");

  const header = (
    <View>
      <View style={{ paddingHorizontal: space.screen }}>
        <ScreenHeader
          title="Donations & Fundraising"
          emoji="💰"
          tone="peach"
          subtitle={role === "admin" ? "Admin view — anonymous donors are visible to you only." : "NGO view — anonymous donors are hidden."}
          style={styles.headerTight}
        />
      </View>
      {/* Tab chips run edge to edge so it's clear the row scrolls. */}
      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0 }} contentContainerStyle={[styles.tabs, { paddingHorizontal: space.screen }]}>
        {TABS.map((t) => (
          <Chip key={t.key} label={t.label} icon={t.icon} selected={tab === t.key} onPress={() => setTab(t.key)} />
        ))}
      </ScrollView>
    </View>
  );

  return (
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: theme.background }} behavior={KEYBOARD_BEHAVIOR}>
      <Screen scroll={false} padded={false} keyboard={false} header={header}>
        <Animated.View key={tab} entering={FadeIn.duration(220)} style={styles.flex}>
          {tab === "overview" && <Overview />}
          {tab === "campaigns" && <Campaigns navigation={navigation} />}
          {tab === "donations" && <Donations navigation={navigation} />}
          {tab === "donors" && <Donors />}
        </Animated.View>
      </Screen>
    </KeyboardAvoidingView>
  );
}

const useRefresh = () => {
  const { theme } = useTheme();
  return (refreshing, onRefresh) => (
    <RefreshControl
      refreshing={refreshing}
      onRefresh={onRefresh}
      tintColor={theme.primary}
      colors={[theme.primary]}
      progressBackgroundColor={theme.surface}
    />
  );
};

// ── Overview ────────────────────────────────────────────────────────────────
function Overview() {
  const { theme, type } = useTheme();
  const refresh = useRefresh();
  const [stats, setStats] = useState(null);
  const [error, setError] = useState(null);
  const [refreshing, setRefreshing] = useState(false);
  const mounted = useMountedRef();

  const load = useCallback(async () => {
    setError(null);
    try {
      const res = await donationApi.getStats();
      if (mounted.current) setStats(normaliseStats(res.data.stats));
    } catch (e) {
      if (mounted.current) setError(errorMessage(e, "Could not load donation stats."));
    }
  }, [mounted]);
  useFocusEffect(useCallback(() => { load(); }, [load]));

  const onRefresh = async () => { setRefreshing(true); await load(); if (mounted.current) setRefreshing(false); };

  if (!stats && !error) return <PawLoader label="Crunching the numbers…" style={styles.loader} />;
  const num = (v) => (typeof v === "number" ? v : Number(v) || 0);
  return (
    <ScrollView contentContainerStyle={styles.body} showsVerticalScrollIndicator={false} refreshControl={refresh(refreshing, onRefresh)}>
      {error ? <ErrorState compact message={error} onRetry={load} /> : null}
      {!!stats && (
        <>
          <View style={styles.statRow}>
            <StatCard index={0} icon="cash-outline" tone="peach" value={formatRs(stats.total_raised)} label="Total raised" />
            <StatCard index={1} icon="calendar-outline" tone="peach" value={formatRs(stats.this_month.raised)} label={`This month (${stats.this_month.count})`} />
          </View>
          <View style={styles.statRow}>
            <StatCard index={2} icon="people-outline" tone="mint" value={num(stats.donor_count)} label="Donors" countUp />
            <StatCard index={3} icon="receipt-outline" tone="mint" value={num(stats.donation_count)} label="Donations" countUp />
          </View>
          <View style={styles.statRow}>
            <StatCard index={4} icon="arrow-up-circle-outline" tone="sky" value={formatRs(stats.total_spent)} label="Spent" />
            <StatCard index={5} icon="wallet-outline" tone="sky" value={formatRs(stats.unspent_balance)} label="Unspent" />
          </View>
          <View style={[styles.summary, { backgroundColor: theme.surfaceAlt, borderColor: theme.border }]}>
            <Ionicons name="information-circle-outline" size={16} color={theme.textSecondary} />
            <Text style={[type.caption, styles.flex, { color: theme.textSecondary }]}>
              Average gift {formatRs(stats.average)} · {stats.active_campaigns} active campaign{stats.active_campaigns === 1 ? "" : "s"} ·
              {" "}{stats.by_status.failed || 0} failed · {stats.by_status.pending || 0} pending
            </Text>
          </View>

          <SectionTitle title="By campaign" emoji="🎯" />
          {stats.by_campaign.length === 0 ? <EmptyState compact mascot="heart" tone="peach" title="No donations yet." /> : null}
          {stats.by_campaign.map((c, i) => (
            <Card key={c.campaign_id || "general"} index={i}>
              <ProgressBar
                percent={c.percent ?? 100}
                label={c.title || "General fund"}
                rightLabel={`${formatRs(c.raised)}${c.goal_amount ? ` / ${formatRs(c.goal_amount)}` : ""}`}
              />
              <Text style={[type.caption, { color: theme.textSecondary, marginTop: 6 }]}>{c.count} donation{c.count === 1 ? "" : "s"}{c.percent != null ? ` · ${c.percent}% of goal` : ""}</Text>
            </Card>
          ))}

          <SectionTitle title="By payment method" emoji="💳" />
          <Card>
            {stats.by_method.length === 0 ? <Text style={[type.small, { color: theme.textSecondary }]}>—</Text> : null}
            {stats.by_method.map((m, i) => (
              <ProgressBar
                key={m.method}
                percent={stats.total_raised ? (m.amount / stats.total_raised) * 100 : 0}
                tone="sky"
                label={`${m.label} (${m.count})`}
                rightLabel={formatRs(m.amount)}
                style={i < stats.by_method.length - 1 ? styles.methodGap : null}
              />
            ))}
          </Card>

          <SectionTitle title="Recent donations" emoji="🕒" />
          {stats.recent.length > 0 ? (
            <Card padding={4}>
              {stats.recent.map((d, i) => (
                <AnimatedListItem key={d.id || i} index={i}>
                  {i > 0 ? <Divider inset /> : null}
                  <PersonRow
                    name={d.donor?.name || (d.is_anonymous ? "Anonymous" : "Deleted user")}
                    anonymous={d.is_anonymous}
                    subtitle={`${d.campaign?.title || "General fund"} · ${formatDate(d.completed_at || d.created_at)}`}
                    right={<Text style={[type.bodyStrong, { color: theme.primary }]}>{formatRs(d.amount)}{' '}</Text>}
                  />
                </AnimatedListItem>
              ))}
            </Card>
          ) : null}
        </>
      )}
    </ScrollView>
  );
}

// Tolerate a partial stats payload instead of crashing on a missing nested field.
const normaliseStats = (s) => (s ? {
  ...s,
  this_month: s.this_month || { raised: 0, count: 0 },
  by_status: s.by_status || {},
  by_campaign: Array.isArray(s.by_campaign) ? s.by_campaign : [],
  by_method: Array.isArray(s.by_method) ? s.by_method : [],
  recent: Array.isArray(s.recent) ? s.recent : [],
} : null);

// Avatar + name/subtitle + right slot, used by the recent / donations / donors lists.
function PersonRow({ name, anonymous, subtitle, extra, right, medal }) {
  const { theme, type } = useTheme();
  return (
    <View style={styles.personRow}>
      <View>
        <Avatar name={anonymous ? undefined : name} emoji={anonymous ? "🕶️" : undefined} tone={anonymous ? "lavender" : undefined} size={40} />
        {medal ? <Text style={styles.medal}>{medal}</Text> : null}
      </View>
      <View style={styles.flex}>
        <Text style={[type.bodyStrong, { color: theme.text }]} numberOfLines={1}>{name}</Text>
        {subtitle ? <Text style={[type.caption, { color: theme.textSecondary }]} numberOfLines={2}>{subtitle}</Text> : null}
        {extra}
      </View>
      {right}
    </View>
  );
}

// ── Campaigns ───────────────────────────────────────────────────────────────
function Campaigns({ navigation }) {
  const { theme, type } = useTheme();
  const refresh = useRefresh();
  const [campaigns, setCampaigns] = useState(null);
  const [error, setError] = useState(null);
  const [refreshing, setRefreshing] = useState(false);
  const mounted = useMountedRef();
  const load = useCallback(async () => {
    setError(null);
    try {
      const res = await donationApi.getCampaigns({ status: "all" });
      if (mounted.current) setCampaigns(res.data.campaigns || []);
    } catch (e) {
      if (mounted.current) setError(errorMessage(e, "Could not load campaigns."));
    }
  }, [mounted]);
  useFocusEffect(useCallback(() => { load(); }, [load]));
  const onRefresh = async () => { setRefreshing(true); await load(); if (mounted.current) setRefreshing(false); };

  return (
    <ScrollView contentContainerStyle={styles.body} showsVerticalScrollIndicator={false} refreshControl={refresh(refreshing, onRefresh)}>
      <Button title="New campaign" icon="add-circle-outline" onPress={() => navigation.navigate("CampaignForm")} fullWidth />
      <View style={styles.hintRow}>
        <Ionicons name="bulb-outline" size={14} color={theme.textSecondary} />
        <Text style={[type.caption, styles.flex, { color: theme.textSecondary }]}>Open a campaign to record spending (fund utilization) or edit it.</Text>
      </View>
      {error ? <ErrorState compact message={error} onRetry={load} /> : null}
      {!campaigns && !error ? (
        <>
          <CampaignSkeleton withCover={false} />
          <CampaignSkeleton withCover={false} />
        </>
      ) : null}
      {campaigns?.length === 0 ? (
        <EmptyState compact mascot="heart" tone="peach" title="No campaigns yet." message="Start one and let the kindness roll in." />
      ) : null}
      {campaigns?.map((c, i) => {
        const ended = c.is_expired && c.status === "active";
        const p = theme.pastel[toneForCategory(c.category)];
        return (
          <Card key={c.id} index={i} onPress={() => navigation.navigate("CampaignDetail", { campaignId: c.id, campaign: c })} accessibilityLabel={`Open campaign ${c.title}`}>
            <View style={styles.rowBetween}>
              <View style={[styles.catBubble, { backgroundColor: p.bg }]}>
                <Text style={styles.catEmoji}>{CATEGORY_META[c.category]?.emoji || "🐾"}</Text>
              </View>
              <Text style={[type.title, styles.flex, { color: theme.text }]} numberOfLines={1}>{c.title}</Text>
              <Badge status={ended ? "closed" : c.status} label={ended ? "ENDED" : undefined} size="sm" />
            </View>
            <ProgressBar percent={c.percent} rightLabel={`${formatRs(c.raised)} / ${formatRs(c.goal_amount)} (${c.percent ?? 0}%)`} label="Raised" style={styles.barGap} />
            <ProgressBar percent={c.spent_percent} tone="sky" label="Spent" rightLabel={`${formatRs(c.spent)} · ${formatRs(c.available)} left`} style={styles.barGap} />
          </Card>
        );
      })}
    </ScrollView>
  );
}

// ── Donations (filters + pagination) ────────────────────────────────────────
function Donations({ navigation }) {
  const { theme, type } = useTheme();
  const [filters, setFilters] = useState({ status: "", campaign_id: "", from: "", to: "", search: "" });
  const [campaigns, setCampaigns] = useState([]);
  const [rows, setRows] = useState([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const mounted = useMountedRef();
  const reqId = useRef(0);
  // Filters behind the rows on screen. "Load more" pages with these, not with
  // text typed into the inputs but not yet applied.
  const appliedRef = useRef(filters);

  useEffect(() => {
    donationApi.getCampaigns({ status: "all" })
      .then((r) => { if (mounted.current) setCampaigns(r.data.campaigns || []); })
      .catch(() => {});
  }, [mounted]);

  const fetchPage = useCallback(async (p, f) => {
    const from = f.from.trim();
    const to = f.to.trim();
    if ((from && !isIsoDate(from)) || (to && !isIsoDate(to))) {
      setError(DATE_ERROR);
      return;
    }
    const id = ++reqId.current; // newer filters win over slower older responses
    setLoading(true);
    setError(null);
    try {
      const params = { page: p, limit: PAGE };
      Object.entries(f).forEach(([k, v]) => { if (v) params[k] = v.trim ? v.trim() : v; });
      const res = await donationApi.getAll(params);
      if (!mounted.current || id !== reqId.current) return;
      const list = res.data.donations || [];
      setRows((prev) => (p === 1 ? list : [...prev, ...list.filter((d) => !prev.some((x) => x.id === d.id))]));
      setTotal(res.data.total ?? list.length);
      setPage(p);
      if (p === 1) appliedRef.current = f;
    } catch (e) {
      if (mounted.current && id === reqId.current) setError(errorMessage(e, "Could not load donations."));
    } finally {
      if (mounted.current && id === reqId.current) setLoading(false);
    }
  }, [mounted]);

  useEffect(() => { fetchPage(1, filters); }, [filters.status, filters.campaign_id]); // eslint-disable-line react-hooks/exhaustive-deps

  const set = (k, v) => setFilters((f) => ({ ...f, [k]: v }));
  const campaignChips = [{ id: "", title: "All" }, { id: "general", title: "General fund" }, ...campaigns.map((c) => ({ id: c.id, title: c.title }))];

  return (
    <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
      <Card>
        <Text style={[type.smallStrong, styles.label, { color: theme.textSecondary }]}>Status</Text>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0 }} contentContainerStyle={styles.chipRow}>
          {STATUS_FILTERS.map((s) => (
            <Chip key={s || "all"} size="sm" selected={filters.status === s} label={s ? s[0].toUpperCase() + s.slice(1) : "All"} onPress={() => set("status", s)} />
          ))}
        </ScrollView>
        <Text style={[type.smallStrong, styles.label, { color: theme.textSecondary }]}>Campaign</Text>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0 }} contentContainerStyle={styles.chipRow}>
          {campaignChips.map((c) => (
            <Chip key={c.id || "all"} size="sm" selected={filters.campaign_id === c.id} label={chipTitle(c.title)} accessibilityLabel={c.title} onPress={() => set("campaign_id", c.id)} />
          ))}
        </ScrollView>
        <View style={styles.twoCol}>
          <Input style={styles.flex} label="From" placeholder="YYYY-MM-DD" leftIcon="calendar-outline" value={filters.from} onChangeText={(v) => set("from", v)} />
          <Input style={styles.flex} label="To" placeholder="YYYY-MM-DD" leftIcon="calendar-outline" value={filters.to} onChangeText={(v) => set("to", v)} />
        </View>
        <Input label="Search donor / receipt" placeholder="Name, email or DON-2026-…" leftIcon="search" value={filters.search} onChangeText={(v) => set("search", v)} />
        <Button title="Apply filters" icon="search" size="sm" variant="soft" loading={loading && page === 1} onPress={() => fetchPage(1, filters)} fullWidth />
      </Card>

      <Text style={[type.caption, styles.count, { color: theme.textSecondary }]}>{total} donation{total === 1 ? "" : "s"}</Text>
      {error ? (
        <ErrorState
          compact
          message={error}
          onRetry={error === DATE_ERROR ? undefined : () => { if (!loading) fetchPage(1, appliedRef.current); }}
        />
      ) : null}
      {loading && rows.length === 0 ? <SkeletonList count={3} /> : null}
      {!loading && !error && reqId.current > 0 && rows.length === 0 ? (
        <EmptyState compact emoji="🔍" title="No donations match" message="Try a different status, campaign or date range." />
      ) : null}
      {rows.map((d, i) => (
        <Card
          key={d.id || i}
          index={i}
          onPress={() => navigation.navigate("DonationReceipt", { donationId: d.id })}
          accessibilityLabel={`Donation of ${formatRs(d.amount)}, ${d.status}`}
          padding={4}
        >
          <PersonRow
            name={d.donor?.name || (d.is_anonymous ? "Anonymous" : "Deleted user")}
            anonymous={d.is_anonymous}
            subtitle={`${d.campaign?.title || "General fund"} · ${methodLabel(d.payment_method, d.card_last4)}`}
            extra={(
              <>
                {d.donor?.email ? <Text style={[type.caption, { color: theme.textSecondary }]} numberOfLines={1}>{d.donor.email}</Text> : null}
                <Text style={[type.caption, { color: theme.textMuted }]}>{formatDateTime(d.created_at)}{d.receipt_number ? ` · ${d.receipt_number}` : ""}</Text>
                {d.failure_reason ? <Text style={[type.caption, { color: theme.error }]}>{d.failure_reason}</Text> : null}
              </>
            )}
            right={(
              <View style={styles.rightCol}>
                <Text style={[type.bodyStrong, { color: theme.text }]}>{formatRs(d.amount)}{' '}</Text>
                <Badge status={d.status} size="sm" />
              </View>
            )}
          />
        </Card>
      ))}
      {loading && rows.length > 0 ? <PawLoader size="sm" style={styles.moreLoader} /> : null}
      {!loading && rows.length < total ? (
        <Button title="Load more" icon="chevron-down" variant="secondary" size="sm" onPress={() => { if (!loading) fetchPage(page + 1, appliedRef.current); }} />
      ) : null}
    </ScrollView>
  );
}

// ── Donors ──────────────────────────────────────────────────────────────────
function Donors() {
  const { theme, type } = useTheme();
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState("total");
  const [donors, setDonors] = useState([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  // Search text behind the rows on screen (medals only make sense unfiltered).
  const [appliedQuery, setAppliedQuery] = useState("");
  const mounted = useMountedRef();
  const reqId = useRef(0);

  const fetchPage = useCallback(async (p, s, q) => {
    const id = ++reqId.current;
    setLoading(true);
    setError(null);
    try {
      const res = await donationApi.getDonors({ page: p, limit: PAGE, sort: s, search: q.trim() || undefined });
      if (!mounted.current || id !== reqId.current) return;
      const list = res.data.donors || [];
      setDonors((prev) => (p === 1 ? list : [...prev, ...list]));
      setTotal(res.data.total ?? list.length);
      setPage(p);
      if (p === 1) setAppliedQuery(q.trim());
    } catch (e) {
      if (mounted.current && id === reqId.current) setError(errorMessage(e, "Could not load donors."));
    } finally {
      if (mounted.current && id === reqId.current) setLoading(false);
    }
  }, [mounted]);

  useEffect(() => { fetchPage(1, sort, search); }, [sort]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
      <Input label="Search donors" placeholder="Name or email" leftIcon="search" value={search} onChangeText={setSearch} />
      <View style={[styles.chipRow, styles.wrapRow]}>
        <Chip selected={sort === "total"} label="Top donors" onPress={() => setSort("total")} />
        <Chip selected={sort === "recent"} label="Most recent" onPress={() => setSort("recent")} />
        <Chip selected={false} icon="search" label="Search" onPress={() => fetchPage(1, sort, search)} />
      </View>
      <Text style={[type.caption, styles.count, { color: theme.textSecondary }]}>{total} donor{total === 1 ? "" : "s"}</Text>
      {error ? <ErrorState compact message={error} onRetry={() => fetchPage(1, sort, search)} /> : null}
      {loading && donors.length === 0 ? <SkeletonList count={4} /> : null}
      {!loading && !error && reqId.current > 0 && donors.length === 0 ? (
        <EmptyState compact mascot="heart" tone="peach" title="No donors yet" message="The first kind soul is just around the corner." />
      ) : null}
      {donors.map((d, i) => {
        // Rank among named donors only, and only for the unfiltered top list.
        const rank = donors.slice(0, i).filter((x) => !x.is_anonymous_group).length;
        const showMedal = sort === "total" && !appliedQuery && !d.is_anonymous_group && rank < MEDALS.length;
        return (
          <Card key={d.donor_id || `anon-${i}`} index={i} padding={4}>
            <PersonRow
              name={d.name}
              anonymous={d.is_anonymous_group}
              medal={showMedal ? MEDALS[rank] : undefined}
              subtitle={d.email || undefined}
              extra={(
                <>
                  <Text style={[type.caption, { color: theme.textSecondary }]}>
                    {d.count} donation{d.count === 1 ? "" : "s"} · {d.causes_supported} cause{d.causes_supported === 1 ? "" : "s"} · last {formatDate(d.last_donation_at)}
                  </Text>
                  {d.anonymous_count ? <Text style={[type.caption, { color: theme.pastel.butter.fg }]}>{d.anonymous_count} given anonymously</Text> : null}
                </>
              )}
              right={<Text style={[type.bodyStrong, { color: theme.primary }]}>{formatRs(d.total)}{' '}</Text>}
            />
          </Card>
        );
      })}
      {loading && donors.length > 0 ? <PawLoader size="sm" style={styles.moreLoader} /> : null}
      {!loading && donors.length < total ? (
        <Button title="Load more" icon="chevron-down" variant="secondary" size="sm" onPress={() => { if (!loading) fetchPage(page + 1, sort, search); }} />
      ) : null}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  headerTight: { marginBottom: 10 },
  tabs: { gap: 8, paddingBottom: 8 },
  body: { paddingHorizontal: 20, paddingTop: 6, paddingBottom: 48 },
  loader: { marginTop: 48 },
  statRow: { flexDirection: "row", gap: 10 },
  summary: { flexDirection: "row", alignItems: "flex-start", gap: 6, padding: 10, borderRadius: 10, borderWidth: StyleSheet.hairlineWidth, marginTop: 8 },
  methodGap: { marginBottom: 12 },
  personRow: { flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 10, paddingHorizontal: 12 },
  medal: { position: "absolute", right: -6, bottom: -4, fontSize: 16 },
  rightCol: { alignItems: "flex-end", gap: 6 },
  hintRow: { flexDirection: "row", alignItems: "center", gap: 6, marginTop: 10, marginBottom: 6 },
  rowBetween: { flexDirection: "row", alignItems: "center", gap: 10 },
  catBubble: { width: 36, height: 36, borderRadius: 18, alignItems: "center", justifyContent: "center" },
  catEmoji: { fontSize: 17 },
  barGap: { marginTop: 10 },
  label: { marginBottom: 6 },
  chipRow: { flexDirection: "row", gap: 8, paddingBottom: 10 },
  wrapRow: { flexWrap: "wrap" },
  twoCol: { flexDirection: "row", gap: 8 },
  count: { marginTop: 12, marginBottom: 4 },
  moreLoader: { marginVertical: 12 },
});
