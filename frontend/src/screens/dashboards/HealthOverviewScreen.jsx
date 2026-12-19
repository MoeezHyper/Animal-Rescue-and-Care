import React, { useEffect, useState } from "react";
import { View, Text, StyleSheet } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import Svg, { Circle } from "react-native-svg";
import Animated, {
  useAnimatedProps,
  useSharedValue,
  withDelay,
  withTiming,
} from "react-native-reanimated";
import { useTheme } from "../../context/ThemeContext";
import { adminApi } from "../../api/index";
import { getErrorMessage } from "../../api/axiosClient";
import { parseServerDate } from "../ai/aiHelpers";
import { checkTitle } from "../ai/checks";
import {
  Screen,
  ScreenHeader,
  Card,
  Badge,
  Button,
  StatCard,
  SectionTitle,
  ProgressBar,
  EmptyState,
  ErrorState,
  FullScreenLoader,
  FadeInView,
  Divider,
  EASE,
  AnimatedPressable,
  usePressScale,
  enter,
  exitFade,
  layoutMove,
} from "../../ui";
import { useCountUp } from "./DashboardKit";
import { useCachedQuery } from "../../hooks/useCachedQuery";
import { qk, TTL } from "../../utils/queryKeys";

// Shared with All Uploads (same cache entry, same shape).
export const fetchHealthOverview = () =>
  adminApi.getHealthOverview().then((res) => res?.data?.overview || {});

// Prediction type -> check name: "eye_disease_cat" -> "Cat eye check".
const formatType = (t) => checkTitle(t, { withSpecies: true });

const toNumber = (v) => {
  const n = Number(v);
  return v == null || v === "" || !Number.isFinite(n) ? null : n;
};

const AnimatedCircle = Animated.createAnimatedComponent(Circle);

// ── Donut ring that sweeps to the average confidence once ────────────────────
const ConfidenceRing = ({ percent, color, track, size = 104, stroke = 11, children }) => {
  const r = (size - stroke) / 2;
  const circumference = 2 * Math.PI * r;
  const target = Math.max(0, Math.min(1, (Number(percent) || 0) / 100));
  const progress = useSharedValue(0);

  useEffect(() => {
    progress.value = withDelay(80, withTiming(target, { duration: 500, easing: EASE.out }));
  }, [target, progress]);

  const animatedProps = useAnimatedProps(() => ({
    strokeDashoffset: circumference * (1 - progress.value),
  }));

  return (
    <View style={{ width: size, height: size, alignItems: "center", justifyContent: "center" }}>
      <Svg width={size} height={size} style={[StyleSheet.absoluteFill, styles.ringSvg]}>
        <Circle cx={size / 2} cy={size / 2} r={r} stroke={track} strokeWidth={stroke} fill="none" />
        <AnimatedCircle
          cx={size / 2}
          cy={size / 2}
          r={r}
          stroke={color}
          strokeWidth={stroke}
          fill="none"
          strokeLinecap="round"
          strokeDasharray={[circumference, circumference]}
          animatedProps={animatedProps}
        />
      </Svg>
      {children}
    </View>
  );
};

// ── "Most common" row: the top item of a category, tap to drop down the rest ──
// Collapsed it shows only the leader (name, checks, bar). Tapping it reveals
// the runners-up (up to the top 5) as a light ranked list.
const MostCommonRow = ({ icon, tone, category, items, maxCount }) => {
  const { theme, type, radius } = useTheme();
  const [open, setOpen] = useState(false);
  const { animatedStyle, handlers } = usePressScale(0.98);
  const p = theme.pastel[tone];
  const top = items[0];
  const rest = items.slice(1);
  const fraction = maxCount > 0 ? top.count / maxCount : 0;
  const expandable = rest.length > 0;
  const checks = (n) => `${n} check${n !== 1 ? "s" : ""}`;

  return (
    <Animated.View layout={layoutMove}>
      <AnimatedPressable
        onPress={expandable ? () => setOpen((o) => !o) : undefined}
        disabled={!expandable}
        {...handlers}
        accessibilityRole={expandable ? "button" : undefined}
        accessibilityState={expandable ? { expanded: open } : undefined}
        accessibilityLabel={`Most common ${category.toLowerCase()}: ${top.name}, ${checks(top.count)}${
          expandable ? `. ${open ? "Hide" : "Show"} ${rest.length} more` : ""
        }`}
        style={[styles.mcRow, animatedStyle]}
      >
        <View style={[styles.mcIconCol, { backgroundColor: p.bg, borderRadius: radius.md }]}>
          <Text style={styles.mcIcon}>{icon}</Text>
        </View>
        <View style={styles.flex}>
          <View style={styles.mcMetaRow}>
            <Text style={[type.overline, styles.flex, { color: theme.textSecondary }]}>{category}</Text>
            <Text style={[type.caption, { color: p.fg }]}>{checks(top.count)}{' '}</Text>
          </View>
          <Text style={[type.title, styles.mcName, { color: theme.text }]} numberOfLines={1}>
            {top.name}
          </Text>
          <ProgressBar value={fraction} tone={tone} height={6} />
        </View>
        {expandable ? (
          <View style={[styles.mcToggle, { backgroundColor: theme.surfaceAlt, borderRadius: radius.pill }]}>
            <Text style={[type.caption, { color: theme.textSecondary }]}>+{rest.length}</Text>
            <Ionicons name={open ? "chevron-up" : "chevron-down"} size={14} color={theme.textSecondary} />
          </View>
        ) : null}
      </AnimatedPressable>

      {open ? (
        <Animated.View entering={enter()} exiting={exitFade()} style={[styles.mcList, { borderColor: theme.border }]}>
          {rest.map((item, i) => (
            <View key={item.name} style={styles.mcItem}>
              <Text style={[type.caption, styles.mcRank, { color: p.fg }]}>{i + 2}</Text>
              <Text style={[type.small, styles.flex, { color: theme.text }]} numberOfLines={1}>
                {item.name}
              </Text>
              <Text style={[type.caption, { color: theme.textSecondary }]}>{item.count}{' '}</Text>
            </View>
          ))}
        </Animated.View>
      ) : null}
    </Animated.View>
  );
};

// Number that counts up once when it mounts (the screen renders it only after data loads).
const CountUpText = ({ value, style }) => {
  const shown = useCountUp(value);
  return <Text style={style}>{shown}</Text>;
};

const confidenceColor = (theme, c) => (c >= 70 ? theme.success : c >= 40 ? theme.warning : theme.error);

export default function HealthOverviewScreen({ navigation }) {
  const { theme, type } = useTheme();
  // Cached (admin aggregate, short TTL): shown instantly on return, refetched
  // on focus when stale and after pets / AI scans change. All Uploads reads
  // the same entry.
  const {
    data,
    error: loadError,
    loading,
    refreshing,
    refresh,
  } = useCachedQuery(qk.adminHealthOverview(), fetchHealthOverview, { ttl: TTL.staffStats });
  const error = loadError ? getErrorMessage(loadError, "Failed to load the health overview.") : null;
  const onRefresh = refresh;
  const retryInitial = refresh;

  if (loading) {
    return <FullScreenLoader message="Loading health overview…" />;
  }

  if (error && !data) {
    return (
      <Screen>
        <ScreenHeader title="Health overview" />
        <ErrorState message={error} onRetry={retryInitial} retrying={loading} />
      </Screen>
    );
  }

  const {
    totalUsers = 0,
    totalPets = 0,
    totalHealthChecks = 0,
    criticalCases = 0,
    recentUploads = [],
    commonDiseases = [],
    commonBreeds = [],
    commonEmotions = [],
    predictionStats = {},
  } = data || {};

  const recentList = (recentUploads || []).map((u) => ({
    ...u,
    confidence: toNumber(u.confidence),
  }));

  const displayedUploads = recentList.slice(0, 3);

  // One row per category in "Most Common"; each drops down to its top 5.
  const mostCommon = [
    { key: "disease", icon: "👁️", category: "Eye problem", items: commonDiseases, tone: "rose" },
    { key: "breed", icon: "🐾", category: "Breed", items: commonBreeds, tone: "mint" },
    { key: "emotion", icon: "😺", category: "Mood", items: commonEmotions, tone: "lavender" },
  ].filter((section) => section.items.length > 0);

  const byType = predictionStats.byType || [];
  const maxTypeCount = byType.length > 0 ? Math.max(...byType.map((t) => Number(t.count) || 0)) : 1;
  const avgConfidence = predictionStats.avgConfidence || 0;
  const lav = theme.pastel.lavender;

  return (
    <Screen refreshing={refreshing} onRefresh={onRefresh}>
      <ScreenHeader title="Health overview" subtitle="Platform-wide health analytics" />
      {error ? (
        <ErrorState compact message={`Couldn't refresh: ${error}`} onRetry={onRefresh} retrying={refreshing} />
      ) : null}

      {/* ── Top Stats Grid ─────────────────────────────────────── */}
      <View style={styles.statsRow}>
        <StatCard value={totalUsers} label="Total users" icon="people-outline" tone="sky" countUp index={0} />
        <StatCard value={totalPets} label="Total pets" icon="paw" tone="mint" countUp index={1} />
      </View>
      <View style={styles.statsRow}>
        <StatCard value={totalHealthChecks} label="Health checks" icon="pulse" tone="lavender" countUp index={2} />
        <StatCard value={criticalCases} label="Critical cases" icon="alert-circle-outline" tone="rose" countUp index={3} />
      </View>

      {/* ── Health check stats ─────────────────────────────────── */}
      <SectionTitle title="Health check stats" icon="sparkles-outline" />
      <FadeInView index={1}>
        <Card>
          <View style={styles.predStatsHeader}>
            <View style={styles.predStatItem}>
              <Text style={[type.overline, { color: theme.textSecondary }]}>Total checks</Text>
              <CountUpText value={toNumber(predictionStats.total) ?? 0} style={[type.display, { color: theme.primary }]} />
              {predictionStats.analyzed != null && predictionStats.total > predictionStats.analyzed ? (
                <Text style={[type.caption, { color: theme.textSecondary }]}>
                  Trends and averages use the latest {predictionStats.analyzed} checks.
                </Text>
              ) : (
                <Text style={[type.caption, { color: theme.textSecondary }]}>Checks run in the app</Text>
              )}
            </View>
            <View style={styles.ringCol} accessible accessibilityLabel={`Average confidence ${avgConfidence}%`}>
              <ConfidenceRing percent={avgConfidence} color={lav.fg} track={lav.bg} size={108} stroke={10}>
                <Text
                  style={[type.h3, styles.ringValue, { color: theme.text }]}
                  numberOfLines={1}
                  adjustsFontSizeToFit
                  minimumFontScale={0.7}
                >
                  {avgConfidence}%{' '}
                </Text>
              </ConfidenceRing>
              <Text style={[type.caption, styles.ringLabel, { color: theme.textSecondary }]} numberOfLines={1}>
                Avg confidence{' '}
              </Text>
            </View>
          </View>

          {byType.length > 0 && (
            <>
              <Divider spacing={14} />
              <View style={styles.typeBars}>
                {byType.map((item, i) => (
                  <View key={item.type || i} style={styles.typeBarRow}>
                    <View style={styles.typeBarLabel}>
                      <Text style={[type.small, styles.flex, { color: theme.text }]} numberOfLines={1}>
                        {formatType(item.type)}
                      </Text>
                      <Text style={[type.smallStrong, { color: theme.primary }]}>{item.count}{' '}</Text>
                    </View>
                    <ProgressBar
                      value={maxTypeCount > 0 ? (Number(item.count) || 0) / maxTypeCount : 0}
                      height={7}
                      accessibilityLabel={`${formatType(item.type)}: ${item.count}`}
                    />
                  </View>
                ))}
              </View>
            </>
          )}
        </Card>
      </FadeInView>

      {/* ── Most Common (tap a row for the rest of its top 5) ───── */}
      {mostCommon.length > 0 && (
        <>
          <SectionTitle title="Most common" icon="trending-up-outline" subtitle="Tap a row to see the top 5" />
          <FadeInView index={2}>
            <Card>
              {mostCommon.map((section, i) => (
                <View
                  key={section.key}
                  style={i > 0 ? [styles.mcDivider, { borderTopColor: theme.border }] : null}
                >
                  <MostCommonRow
                    icon={section.icon}
                    tone={section.tone}
                    category={section.category}
                    items={section.items}
                    maxCount={totalHealthChecks || 1}
                  />
                </View>
              ))}
            </Card>
          </FadeInView>
        </>
      )}

      {totalHealthChecks === 0 && (
        <EmptyState
          compact
          mascot="paw"
          title="No health checks yet"
          message="Trends show up here once owners run health checks."
        />
      )}

      {/* ── Recent checks ──────────────────────────────────────── */}
      {displayedUploads.length > 0 && (
        <>
          <SectionTitle title="Recent checks" icon="cloud-upload-outline" />
          {displayedUploads.map((u, i) => (
            <Card key={u.id} index={i}>
              <View style={styles.uploadTop}>
                <Badge label={formatType(u.prediction_type)} tone="lavender" size="sm" />
                {u.confidence != null && (
                  <Text style={[type.bodyStrong, { color: confidenceColor(theme, u.confidence) }]}>
                    {u.confidence.toFixed(1)}%{' '}
                  </Text>
                )}
              </View>
              <Text style={[type.title, { color: theme.text }]}>{u.result_summary}</Text>
              {u.confidence != null && (
                <ProgressBar
                  value={u.confidence / 100}
                  color={confidenceColor(theme, u.confidence)}
                  height={5}
                  style={styles.uploadBar}
                  accessibilityLabel={`Confidence ${u.confidence.toFixed(1)} percent`}
                />
              )}
              <Text style={[type.caption, { color: theme.textMuted, marginTop: 6 }]}>
                {/* UTC from the server → shown in local time */}
                {parseServerDate(u.created_at)?.toLocaleString("en-US", {
                  month: "short",
                  day: "numeric",
                  year: "numeric",
                  hour: "2-digit",
                  minute: "2-digit",
                }) || ""}
              </Text>
            </Card>
          ))}
          {recentList.length > 3 && (
            <Button
              title={`See all ${recentList.length}`}
              variant="soft"
              iconRight="arrow-forward"
              fullWidth
              style={styles.showMore}
              onPress={() => navigation.navigate("AllUploads")}
            />
          )}
        </>
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  ringSvg: { transform: [{ rotate: "-90deg" }] },
  ringCol: { alignItems: "center", gap: 6 },
  ringValue: { maxWidth: 76, textAlign: "center" },
  ringLabel: { textAlign: "center" },
  statsRow: { flexDirection: "row", gap: 10 },

  predStatsHeader: { flexDirection: "row", alignItems: "center", gap: 16 },
  predStatItem: { flex: 1, gap: 2 },
  typeBars: { gap: 12 },
  typeBarRow: { gap: 6 },
  typeBarLabel: { flexDirection: "row", alignItems: "center", gap: 8 },


  uploadTop: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: 8,
  },
  uploadBar: { marginTop: 8 },
  showMore: { marginTop: 10 },

  mcRow: { flexDirection: "row", alignItems: "center", gap: 14, paddingVertical: 4 },
  mcIconCol: { width: 46, height: 46, alignItems: "center", justifyContent: "center" },
  mcIcon: { fontSize: 22 },
  mcMetaRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginBottom: 2 },
  mcName: { marginBottom: 8 },
  mcDivider: { borderTopWidth: 1, marginTop: 12, paddingTop: 12 },
  mcToggle: { flexDirection: "row", alignItems: "center", gap: 2, paddingVertical: 4, paddingHorizontal: 8 },
  mcList: { marginTop: 10, marginLeft: 60, borderLeftWidth: 2, paddingLeft: 12, gap: 8 },
  mcItem: { flexDirection: "row", alignItems: "center", gap: 10 },
  mcRank: { width: 16, textAlign: "center" },
});
