import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { View, Text, StyleSheet, ScrollView, KeyboardAvoidingView, InteractionManager, Pressable } from "react-native";
import { useFocusEffect } from "@react-navigation/native";
import { RefreshScrollView } from "../../ui/PawRefresh";
import { Ionicons } from "@expo/vector-icons";
import Animated from "react-native-reanimated";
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
  fadeIn,
} from "../../ui";
import ProgressBar from "./ProgressBar";
import { CampaignSkeleton, toneForCategory } from "./donationUi";
import { formatRs, formatRsShort, formatDate, formatDateTime, methodLabel, isIsoDate, CATEGORY_META } from "../../utils/donationFormat";
import { KEYBOARD_BEHAVIOR, errorMessage, useMountedRef } from "../../utils/screenHelpers";
import { useCachedQuery } from "../../hooks/useCachedQuery";
import { qk, TTL } from "../../utils/queryKeys";
import { useRegion } from "../../hooks/useRegion";

const TABS = [
  { key: "overview", label: "Overview", icon: "stats-chart-outline" },
  { key: "campaigns", label: "Campaigns", icon: "flag-outline" },
  { key: "donations", label: "Donations", icon: "card-outline" },
  { key: "donors", label: "Donors", icon: "people-outline" },
];
const STATUS_FILTERS = ["", "completed", "failed", "pending", "refunded"];
// Status chips carry a coloured dot and a matching tint ("All" has neither).
const STATUS_LOOK = {
  completed: { dot: "#22C55E", tone: "mint" },
  failed: { dot: "#EF4444", tone: "rose" },
  pending: { dot: "#EAB308", tone: "butter" },
  refunded: { dot: "#3B82F6", tone: "sky" },
};
const PAGE = 20;
const MEDALS = ["🥇", "🥈", "🥉"];
const DATE_ERROR = "Dates must be YYYY-MM-DD.";
// Long campaign titles are shortened so the chip keeps its rounded edge.
const chipTitle = (t) => (t.length > 24 ? `${t.slice(0, 23)}…` : t);
const EMPTY_LIST = [];

// Refetch the first page when the screen comes back into focus (e.g. back from
// a receipt), but not on the first focus: the mount effect already loads it.
// Runs after the transition so going back stays smooth.
function useRefocusReload(reload) {
  const seen = useRef(false);
  const reloadRef = useRef(reload);
  reloadRef.current = reload;
  useFocusEffect(useCallback(() => {
    if (!seen.current) { seen.current = true; return undefined; }
    const task = InteractionManager.runAfterInteractions(() => reloadRef.current());
    return () => task.cancel();
  }, []));
}

// Same shape as the Donations screen's entry for qk.campaigns("all").
const fetchAllCampaigns = () =>
  donationApi.getCampaigns({ status: "all" }).then((res) => ({
    campaigns: res.data.campaigns || [],
    generalFund: res.data.general_fund || null,
  }));

// Admin / NGO: stats, campaigns (create, edit), donations with filters, donor list.
export default function DonationManageScreen({ navigation }) {
  const { theme, space } = useTheme();
  useRegion(); // re-render when the currency changes (Settings > Region)
  const { role } = useAuth();
  const [tab, setTab] = useState("overview");
  // Campaign filter the Donations tab opens with (set by an Overview row).
  const [donationsCampaign, setDonationsCampaign] = useState("");
  const openTab = (key) => { setDonationsCampaign(""); setTab(key); };
  const showDonationsFor = (campaignId) => { setDonationsCampaign(campaignId); setTab("donations"); };

  const header = (
    <View>
      <View style={{ paddingHorizontal: space.screen }}>
        <ScreenHeader
          title="Manage donations"
          subtitle={role === "admin" ? "You can see anonymous donors" : "Anonymous donors stay hidden"}
          style={styles.headerTight}
        />
      </View>
      {/* Tab chips run edge to edge so it's clear the row scrolls. */}
      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0 }} contentContainerStyle={[styles.tabs, { paddingHorizontal: space.screen }]}>
        {TABS.map((t) => (
          <Chip key={t.key} label={t.label} icon={t.icon} selected={tab === t.key} onPress={() => openTab(t.key)} />
        ))}
      </ScrollView>
    </View>
  );

  return (
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: theme.background }} behavior={KEYBOARD_BEHAVIOR}>
      <Screen scroll={false} padded={false} keyboard={false} header={header}>
        <Animated.View key={tab} entering={fadeIn(0, 160)} style={styles.flex}>
          {tab === "overview" && <Overview navigation={navigation} onShowDonations={showDonationsFor} />}
          {tab === "campaigns" && <Campaigns navigation={navigation} />}
          {tab === "donations" && <Donations navigation={navigation} initialCampaignId={donationsCampaign} />}
          {tab === "donors" && <Donors />}
        </Animated.View>
      </Screen>
    </KeyboardAvoidingView>
  );
}

// ── Overview ────────────────────────────────────────────────────────────────
function Overview({ navigation, onShowDonations }) {
  const { theme, type } = useTheme();
  useRegion(); // re-render when the currency changes (Settings > Region)
  const { role } = useAuth();
  // Same cache entry as the admin dashboard's donation total: instant on
  // return, refetched on focus when stale and after any donation / campaign
  // change (invalidateDonationQueries).
  const statsQ = useCachedQuery(
    qk.donationStats(role),
    () => donationApi.getStats().then((res) => res?.data?.stats || null),
    { ttl: TTL.staffStats },
  );
  const stats = useMemo(() => normaliseStats(statsQ.data), [statsQ.data]);
  const error = statsQ.error ? errorMessage(statsQ.error, "Could not load donation stats.") : null;
  const { refreshing, refresh: onRefresh } = statsQ;
  const load = statsQ.refresh;

  if (!stats && !error) return <PawLoader label="Crunching the numbers…" style={styles.loader} />;
  const num = (v) => (typeof v === "number" ? v : Number(v) || 0);
  return (
    <RefreshScrollView contentContainerStyle={styles.body} showsVerticalScrollIndicator={false} refreshing={refreshing} onRefresh={onRefresh}>
      {error ? <ErrorState compact message={error} onRetry={load} /> : null}
      {!!stats && (
        <>
          <View style={styles.statRow}>
            <StatCard index={0} icon="cash-outline" tone="peach" value={formatRsShort(stats.total_raised)} label="Total raised" accessibilityLabel={`Total raised: ${formatRs(stats.total_raised)}`} />
            <StatCard index={1} icon="calendar-outline" tone="peach" value={formatRsShort(stats.this_month.raised)} label={`This month (${stats.this_month.count})`} accessibilityLabel={`This month: ${formatRs(stats.this_month.raised)} from ${stats.this_month.count} donations`} />
          </View>
          <View style={styles.statRow}>
            <StatCard index={2} icon="people-outline" tone="mint" value={num(stats.donor_count)} label="Donors" countUp />
            <StatCard index={3} icon="receipt-outline" tone="mint" value={num(stats.donation_count)} label="Donations" countUp />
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
          {/* A campaign opens its page; the general fund (no page) opens its donations. */}
          {stats.by_campaign.map((c, i) => (
            <Card
              key={c.campaign_id || "general"}
              index={i}
              onPress={() => (c.campaign_id
                ? navigation.navigate("CampaignDetail", { campaignId: c.campaign_id })
                : onShowDonations("general"))}
              accessibilityLabel={c.campaign_id ? `Open campaign ${c.title}` : "Show general fund donations"}
            >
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
            {stats.by_method.length === 0 ? <Text style={[type.small, { color: theme.textSecondary }]}>-</Text> : null}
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
                  <Pressable
                    onPress={() => d.id && navigation.navigate("DonationReceipt", { donationId: d.id })}
                    disabled={!d.id}
                    accessibilityRole="button"
                    accessibilityLabel={`Donation of ${formatRs(d.amount)}`}
                    style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}
                  >
                    <PersonRow
                      name={d.donor?.name || (d.is_anonymous ? "Anonymous" : "Deleted user")}
                      anonymous={d.is_anonymous}
                      subtitle={`${d.campaign?.title || "General fund"} · ${formatDate(d.completed_at || d.created_at)}`}
                      right={<Text style={[type.bodyStrong, { color: theme.primary }]} numberOfLines={1}>{formatRs(d.amount)}{' '}</Text>}
                    />
                  </Pressable>
                </AnimatedListItem>
              ))}
            </Card>
          ) : null}
        </>
      )}
    </RefreshScrollView>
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
  useRegion(); // re-render when the currency changes (Settings > Region)
  const { role } = useAuth();
  // Same cache entry as the public Donations screen; refetched on focus when
  // stale and after creating / editing a campaign.
  const campaignsQ = useCachedQuery(qk.campaigns("all"), fetchAllCampaigns, { ttl: TTL.campaigns });
  const campaigns = campaignsQ.data ? campaignsQ.data.campaigns : null;
  const error = campaignsQ.error ? errorMessage(campaignsQ.error, "Could not load campaigns.") : null;
  const { refreshing, refresh: onRefresh } = campaignsQ;
  const load = campaignsQ.refresh;

  return (
    <RefreshScrollView contentContainerStyle={styles.body} showsVerticalScrollIndicator={false} refreshing={refreshing} onRefresh={onRefresh}>
      <Button title="New campaign" icon="add-circle-outline" onPress={() => navigation.navigate("CampaignForm")} fullWidth />
      <View style={styles.hintRow}>
        <Ionicons name="bulb-outline" size={14} color={theme.textSecondary} />
        <Text style={[type.caption, styles.flex, { color: theme.textSecondary }]}>
          {role === "admin"
            ? "Open a campaign to see its supporters or edit it."
            : "Open a campaign to see its supporters. You can edit the ones you started."}
        </Text>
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
              <Text style={[type.title, styles.flex, { color: theme.text }]} numberOfLines={2}>{c.title}</Text>
              <Badge inRow status={ended ? "closed" : c.status} label={ended ? "ENDED" : undefined} size="sm" />
            </View>
            <ProgressBar percent={c.percent} rightLabel={`${formatRs(c.raised)} / ${formatRs(c.goal_amount)} (${c.percent ?? 0}%)`} label="Raised" style={styles.barGap} />
          </Card>
        );
      })}
    </RefreshScrollView>
  );
}

// ── Donations (filters + pagination) ────────────────────────────────────────
function Donations({ navigation, initialCampaignId = "" }) {
  const { theme, type } = useTheme();
  useRegion(); // re-render when the currency changes (Settings > Region)
  const [filters, setFilters] = useState({ status: "", campaign_id: initialCampaignId, from: "", to: "", search: "" });
  const [refreshing, setRefreshing] = useState(false);
  const campaignsQ = useCachedQuery(qk.campaigns("all"), fetchAllCampaigns, { ttl: TTL.campaigns });
  const campaigns = campaignsQ.data?.campaigns || EMPTY_LIST;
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

  // Pull to refresh and coming back reload the rows on screen (applied filters).
  const onRefresh = async () => {
    setRefreshing(true);
    await fetchPage(1, appliedRef.current);
    if (mounted.current) setRefreshing(false);
  };
  useRefocusReload(() => fetchPage(1, appliedRef.current));

  const set = (k, v) => setFilters((f) => ({ ...f, [k]: v }));
  // "All campaigns" first ("" = all), then the general fund and each campaign.
  const campaignChips = [
    { id: "", title: "All campaigns" },
    { id: "general", title: "General fund" },
    ...campaigns.map((c) => ({ id: c.id, title: c.title })),
  ];

  return (
    <RefreshScrollView
      contentContainerStyle={styles.body}
      keyboardShouldPersistTaps="handled"
      showsVerticalScrollIndicator={false}
      refreshing={refreshing}
      onRefresh={onRefresh}
    >
      {/* Row 1: payment status (one always selected). */}
      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.bleed} contentContainerStyle={styles.bleedPad}>
        {STATUS_FILTERS.map((s) => {
          const label = s ? s[0].toUpperCase() + s.slice(1) : "All";
          const look = STATUS_LOOK[s] || {};
          return (
            <Chip
              key={s || "all"}
              size="sm"
              label={label}
              dot={look.dot}
              tone={look.tone}
              selected={filters.status === s}
              onPress={() => set("status", s)}
              accessibilityLabel={`Status: ${label}`}
            />
          );
        })}
      </ScrollView>
      {/* Row 2: campaign (one always selected). */}
      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.bleed} contentContainerStyle={[styles.bleedPad, styles.filterRow2]}>
        {campaignChips.map((c) => (
          <Chip
            key={c.id || "all"}
            size="sm"
            label={chipTitle(c.title)}
            icon={c.id === "" ? undefined : c.id === "general" ? "wallet-outline" : "flag-outline"}
            tone={c.id === "" ? undefined : "sky"}
            selected={filters.campaign_id === c.id}
            onPress={() => set("campaign_id", c.id)}
            accessibilityLabel={`Campaign: ${c.title}`}
          />
        ))}
      </ScrollView>
      <Card>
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
                <Text style={[type.bodyStrong, { color: theme.text }]} numberOfLines={1}>{formatRs(d.amount)}{' '}</Text>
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
    </RefreshScrollView>
  );
}

// ── Donors ──────────────────────────────────────────────────────────────────
function Donors() {
  const { theme, type } = useTheme();
  useRegion(); // re-render when the currency changes (Settings > Region)
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState("total");
  const [donors, setDonors] = useState([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [refreshing, setRefreshing] = useState(false);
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

  // Pull to refresh and coming back reload the list on screen (applied search).
  const onRefresh = async () => {
    setRefreshing(true);
    await fetchPage(1, sort, appliedQuery);
    if (mounted.current) setRefreshing(false);
  };
  useRefocusReload(() => fetchPage(1, sort, appliedQuery));

  return (
    <RefreshScrollView
      contentContainerStyle={styles.body}
      keyboardShouldPersistTaps="handled"
      showsVerticalScrollIndicator={false}
      refreshing={refreshing}
      onRefresh={onRefresh}
    >
      <Input label="Search donors" placeholder="Name or email" leftIcon="search" value={search} onChangeText={setSearch} />
      <View style={[styles.chipRow, styles.wrapRow, styles.filterRow2]}>
        <Chip size="sm" selected={sort === "total"} label="Top donors" onPress={() => setSort("total")} accessibilityLabel="Sort: Top donors" />
        <Chip size="sm" selected={sort === "recent"} label="Most recent" onPress={() => setSort("recent")} accessibilityLabel="Sort: Most recent" />
        <View style={[styles.filterDivider, { backgroundColor: theme.border }]} />
        <Chip size="sm" selected={false} icon="search" label="Search" onPress={() => fetchPage(1, sort, search)} accessibilityLabel="Search donors" />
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
              right={<Text style={[type.bodyStrong, { color: theme.primary }]} numberOfLines={1}>{formatRs(d.total)}{' '}</Text>}
            />
          </Card>
        );
      })}
      {loading && donors.length > 0 ? <PawLoader size="sm" style={styles.moreLoader} /> : null}
      {!loading && donors.length < total ? (
        <Button title="Load more" icon="chevron-down" variant="secondary" size="sm" onPress={() => { if (!loading) fetchPage(page + 1, sort, search); }} />
      ) : null}
    </RefreshScrollView>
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
  chipRow: { flexDirection: "row", gap: 8, paddingBottom: 10 },
  wrapRow: { flexWrap: "wrap" },
  // Horizontal filter rows bleed to the screen edges (body padding is 20).
  bleed: { flexGrow: 0, marginHorizontal: -20 },
  bleedPad: { paddingHorizontal: 20, gap: 8, paddingBottom: 10 },
  filterRow2: { alignItems: "center" },
  filterDivider: { width: StyleSheet.hairlineWidth * 2, height: 18, marginHorizontal: 2 },
  twoCol: { flexDirection: "row", gap: 8 },
  count: { marginTop: 12, marginBottom: 4 },
  moreLoader: { marginVertical: 12 },
});
