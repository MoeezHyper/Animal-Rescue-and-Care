import React, { useState, useMemo } from "react";
import { View, Text, StyleSheet, ScrollView } from "react-native";
import { RefreshFlatList } from "../../ui/PawRefresh";
import { Ionicons } from "@expo/vector-icons";
import { useTheme } from "../../context/ThemeContext";
import { parseServerDate } from "../ai/aiHelpers";
import { checkTitle } from "../ai/checks";
import {
  Screen,
  ScreenHeader,
  Card,
  Badge,
  Button,
  Chip,
  ProgressBar,
  EmptyState,
  ErrorState,
  SkeletonList,
  AnimatedListItem,
  useScreenPadding,
} from "../../ui";
import { getErrorMessage } from "../../api/axiosClient";
import { useCachedQuery } from "../../hooks/useCachedQuery";
import { useStaleErrorToast } from "../../hooks/useStaleErrorToast";
import { qk, TTL } from "../../utils/queryKeys";
import { fetchHealthOverview } from "./HealthOverviewScreen";

// Server timestamps are UTC (zone-less ones included); compare as epoch ms.
const toTime = (value) => parseServerDate(value)?.getTime() || 0;

const SORT_OPTIONS = [
  { key: "newest", label: "Newest" },
  { key: "oldest", label: "Oldest" },
  { key: "confidence", label: "Confidence" },
];

// Optional type filter: tap a chip again to show every type.
const TYPE_FILTERS = [
  { key: "emotion", label: "Mood check", tone: "lavender" },
  { key: "eye_disease", label: "Eye check", tone: "sky" },
  { key: "breed", label: "Breed check", tone: "mint" },
];

// "eye_disease_cat" -> "Cat eye check" (same names as the rest of the app).
const getTypeLabel = (u) => checkTitle(u?.prediction_type, { withSpecies: true, result: u?.result });

// Icon + pastel per prediction family.
const getTypeVisual = (type) => {
  const t = type?.toLowerCase() || "";
  if (t.includes("emotion")) return { icon: "happy-outline", tone: "lavender" };
  if (t.includes("eye")) return { icon: "eye-outline", tone: "sky" };
  if (t.includes("breed")) return { icon: "paw-outline", tone: "mint" };
  return { icon: "sparkles-outline", tone: "butter" };
};

const formatDate = (dateStr) => {
  const d = parseServerDate(dateStr);
  if (!d) return "";
  return d.toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
};

export default function AllUploadsScreen({ route }) {
  const { theme, type, radius, space } = useTheme();
  const pad = useScreenPadding();
  // Same cache entry as Health overview (already in memory when opened from
  // there), so the list is instant and pull-to-refresh / invalidation keep it
  // current. `uploads` in the params is only a fallback for older callers.
  const { data, error: loadError, loading, refreshing, refresh } = useCachedQuery(
    qk.adminHealthOverview(),
    fetchHealthOverview,
    { ttl: TTL.staffStats },
  );
  const rawUploads = data ? data.recentUploads : route.params?.uploads;
  const hasList = !!data || Array.isArray(route.params?.uploads);
  const error = loadError && !hasList ? getErrorMessage(loadError, "Couldn't load the checks.") : null;
  useStaleErrorToast(loadError, hasList);
  const uploads = useMemo(
    () =>
      (Array.isArray(rawUploads) ? rawUploads : []).map((u) => {
        const n = Number(u.confidence);
        return { ...u, confidence: u.confidence == null || !Number.isFinite(n) ? null : n };
      }),
    [rawUploads],
  );

  const [sortBy, setSortBy] = useState("newest");
  const [filterType, setFilterType] = useState("all");

  const filteredAndSorted = useMemo(() => {
    let items = [...uploads];

    // Filter
    if (filterType !== "all") {
      items = items.filter((item) =>
        item.prediction_type?.toLowerCase().startsWith(filterType.toLowerCase())
      );
    }

    // Sort
    if (sortBy === "newest") {
      items.sort((a, b) => toTime(b.created_at) - toTime(a.created_at));
    } else if (sortBy === "oldest") {
      items.sort((a, b) => toTime(a.created_at) - toTime(b.created_at));
    } else if (sortBy === "confidence") {
      items.sort((a, b) => (b.confidence || 0) - (a.confidence || 0));
    }

    return items;
  }, [uploads, sortBy, filterType]);

  // Horizontal chip rows bleed to the screen edges.
  const bleed = { flexGrow: 0, marginHorizontal: -space.screen };
  const bleedPad = { paddingHorizontal: space.screen, gap: 8, paddingBottom: 10 };

  const confidenceColor = (c) => (c >= 70 ? theme.success : c >= 40 ? theme.warning : theme.error);

  const renderItem = ({ item: u, index }) => {
    const visual = getTypeVisual(u.prediction_type);
    const p = theme.pastel[visual.tone];
    return (
      <AnimatedListItem index={index}>
        <Card>
          <View style={styles.uploadTop}>
            <View style={[styles.typeIcon, { backgroundColor: p.bg, borderRadius: radius.md }]}>
              <Ionicons name={visual.icon} size={20} color={p.fg} />
            </View>
            <View style={styles.flex}>
              <Badge label={getTypeLabel(u)} tone={visual.tone} size="sm" />
              <Text style={[type.title, styles.result, { color: theme.text }]} numberOfLines={2}>
                {u.result_summary || "N/A"}
              </Text>
            </View>
            {u.confidence != null && (
              <Text style={[type.bodyStrong, { color: confidenceColor(u.confidence) }]}>
                {u.confidence.toFixed(1)}%{' '}
              </Text>
            )}
          </View>
          {u.confidence != null && (
            <ProgressBar
              value={u.confidence / 100}
              color={confidenceColor(u.confidence)}
              height={5}
              style={styles.bar}
              accessibilityLabel={`Confidence ${u.confidence.toFixed(1)} percent`}
            />
          )}
          <View style={styles.dateRow}>
            <Ionicons name="time-outline" size={12} color={theme.textMuted} />
            <Text style={[type.caption, styles.flex, { color: theme.textMuted }]}>{formatDate(u.created_at)}</Text>
          </View>
        </Card>
      </AnimatedListItem>
    );
  };

  // FlatList (not ScrollView + map): this repository can hold every upload.
  return (
    <Screen scroll={false} padded={false} edges={[]}>
      <RefreshFlatList
        style={styles.flex}
        contentContainerStyle={pad}
        showsVerticalScrollIndicator={false}
        data={filteredAndSorted}
        keyExtractor={(u, index) => String(u.id ?? index)}
        renderItem={renderItem}
        initialNumToRender={10}
        windowSize={7}
        refreshing={refreshing}
        onRefresh={refresh}
        refreshOffset={pad.paddingTop}
        ListHeaderComponent={
          <>
            <ScreenHeader
              title="Recent checks"
              subtitle={uploads.length === 1 ? "Latest health check" : `Latest ${uploads.length} health checks`}
            />

            {/* Row 1: sort (one always selected). */}
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              style={bleed}
              contentContainerStyle={bleedPad}
            >
              {SORT_OPTIONS.map((opt) => (
                <Chip
                  key={opt.key}
                  size="sm"
                  label={opt.label}
                  selected={sortBy === opt.key}
                  onPress={() => setSortBy(opt.key)}
                  accessibilityLabel={`Sort: ${opt.label}`}
                />
              ))}
            </ScrollView>
            {/* Row 2: optional type filter; tap a selected chip again to clear. */}
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              style={bleed}
              contentContainerStyle={bleedPad}
            >
              {TYPE_FILTERS.map((opt) => (
                <Chip
                  key={opt.key}
                  size="sm"
                  label={opt.label}
                  dot={theme.pastel[opt.tone].fg}
                  tone={opt.tone}
                  selected={filterType === opt.key}
                  onPress={() => setFilterType(filterType === opt.key ? "all" : opt.key)}
                  accessibilityLabel={`Type: ${opt.label}`}
                />
              ))}
            </ScrollView>

            {/* Results Count Info */}
            <Text style={[type.caption, styles.resultCount, { color: theme.textSecondary }]}>
              Showing {filteredAndSorted.length} of {uploads.length} {uploads.length === 1 ? "check" : "checks"}
            </Text>
          </>
        }
        ListEmptyComponent={
          loading && !hasList ? (
            <SkeletonList count={4} />
          ) : error ? (
            <ErrorState message={error} onRetry={refresh} retrying={refreshing} />
          ) : filterType === "all" ? (
            <EmptyState
              mascot="cat"
              title="No health checks yet"
              message="Checks run in the app show up here."
            />
          ) : (
            <EmptyState
              mascot="cat"
              title={`No ${(TYPE_FILTERS.find((t) => t.key === filterType)?.label || "check").toLowerCase()}s in the recent checks`}
              action={<Button title="Show all types" size="sm" variant="secondary" onPress={() => setFilterType("all")} />}
            />
          )
        }
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  resultCount: { marginBottom: 6 },
  uploadTop: { flexDirection: "row", alignItems: "flex-start", gap: 12 },
  typeIcon: { width: 42, height: 42, alignItems: "center", justifyContent: "center" },
  result: { marginTop: 6 },
  bar: { marginTop: 12 },
  dateRow: { flexDirection: "row", alignItems: "center", gap: 4, marginTop: 8 },
});
