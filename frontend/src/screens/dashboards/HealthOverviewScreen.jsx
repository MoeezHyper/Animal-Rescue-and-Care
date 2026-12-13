import React, { useEffect, useState, useCallback } from "react";
import { View, Text, StyleSheet } from "react-native";
import Svg, { Circle } from "react-native-svg";
import Animated, {
  Easing,
  useAnimatedProps,
  useSharedValue,
  withDelay,
  withTiming,
} from "react-native-reanimated";
import { useTheme } from "../../context/ThemeContext";
import { adminApi } from "../../api/index";
import { getErrorMessage } from "../../api/axiosClient";
import { parseServerDate } from "../ai/aiHelpers";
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
} from "../../ui";
import { useCountUp } from "./DashboardKit";

// ── Prediction-type human-readable labels ────────────────────────────────────
const TYPE_LABELS = {
  emotion_cat: "Cat Emotion",
  emotion_dog: "Dog Emotion",
  eye_disease: "Eye Disease",
  eye_disease_cat: "Cat Eye Disease",
  eye_disease_dog: "Dog Eye Disease",
  breed: "Breed",
  breed_cat: "Cat Breed",
  breed_dog: "Dog Breed",
};

const formatType = (t) => TYPE_LABELS[t] || t?.replace(/_/g, " ") || "Unknown";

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
    progress.value = withDelay(150, withTiming(target, { duration: 900, easing: Easing.out(Easing.cubic) }));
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

// ── Ranked bar row for the top-5 breakdowns ──────────────────────────────────
const ConditionBar = ({ rank, condition, count, maxCount, tone }) => {
  const { theme, type } = useTheme();
  const p = theme.pastel[tone];
  const fraction = maxCount > 0 ? count / maxCount : 0;

  return (
    <View style={styles.conditionRow}>
      <View style={styles.conditionInfo}>
        <View style={[styles.rank, { backgroundColor: p.bg }]}>
          <Text style={[type.caption, { color: p.fg }]}>{rank}</Text>
        </View>
        <Text style={[type.smallStrong, styles.flex, { color: theme.text }]} numberOfLines={1}>
          {condition}
        </Text>
        <Text style={[type.smallStrong, { color: theme.textSecondary }]}>{count}{' '}</Text>
      </View>
      <ProgressBar value={fraction} tone={tone} height={8} accessibilityLabel={`${condition}: ${count}`} />
    </View>
  );
};

const MostCommonRow = ({ icon, tone, category, name, count, maxCount }) => {
  const { theme, type, radius } = useTheme();
  const p = theme.pastel[tone];
  const fraction = maxCount > 0 ? count / maxCount : 0;

  return (
    <View style={styles.mcRow}>
      <View style={[styles.mcIconCol, { backgroundColor: p.bg, borderRadius: radius.md }]}>
        <Text style={styles.mcIcon}>{icon}</Text>
      </View>
      <View style={styles.flex}>
        <View style={styles.mcMetaRow}>
          <Text style={[type.overline, styles.flex, { color: theme.textSecondary }]}>{category}</Text>
          <Text style={[type.caption, { color: p.fg }]}>
            {count} check{count !== 1 ? "s" : ""}{' '}
          </Text>
        </View>
        <Text style={[type.title, styles.mcName, { color: theme.text }]} numberOfLines={1}>
          {name}
        </Text>
        <ProgressBar value={fraction} tone={tone} height={6} accessibilityLabel={`${name}: ${count} checks`} />
      </View>
    </View>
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
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState(null);

  const mountedRef = React.useRef(true);

  const load = useCallback(async () => {
    try {
      const res = await adminApi.getHealthOverview();
      if (!mountedRef.current) return;
      setError(null);
      setData(res.data?.overview || {});
    } catch (e) {
      if (!mountedRef.current) return;
      setError(getErrorMessage(e, "Failed to load the health overview."));
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    (async () => {
      await load();
      if (mountedRef.current) setLoading(false);
    })();
    return () => {
      mountedRef.current = false;
    };
  }, [load]);

  const onRefresh = async () => {
    if (refreshing) return;
    setRefreshing(true);
    try {
      await load();
    } finally {
      if (mountedRef.current) setRefreshing(false);
    }
  };

  const retryInitial = async () => {
    setLoading(true);
    try {
      await load();
    } finally {
      if (mountedRef.current) setLoading(false);
    }
  };

  if (loading) {
    return <FullScreenLoader message="Loading health overview…" />;
  }

  if (error && !data) {
    return (
      <Screen>
        <ScreenHeader title="Health Overview" emoji="🏥" tone="sky" />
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

  const maxDiseaseCount =
    commonDiseases.length > 0
      ? Math.max(...commonDiseases.map((c) => c.count))
      : 1;

  const maxBreedCount =
    commonBreeds.length > 0
      ? Math.max(...commonBreeds.map((c) => c.count))
      : 1;

  const maxEmotionCount =
    commonEmotions.length > 0
      ? Math.max(...commonEmotions.map((c) => c.count))
      : 1;

  const displayedUploads = recentList.slice(0, 3);

  const TREND_SECTIONS = [
    { key: "disease", title: "👁️ Eye Conditions", items: commonDiseases, max: maxDiseaseCount, tone: "rose" },
    { key: "breed", title: "🐾 Breeds", items: commonBreeds, max: maxBreedCount, tone: "mint" },
    { key: "emotion", title: "😺 Emotions", items: commonEmotions, max: maxEmotionCount, tone: "lavender" },
  ].filter((section) => section.items.length > 1);

  const byType = predictionStats.byType || [];
  const maxTypeCount = byType.length > 0 ? Math.max(...byType.map((t) => Number(t.count) || 0)) : 1;
  const avgConfidence = predictionStats.avgConfidence || 0;
  const lav = theme.pastel.lavender;

  return (
    <Screen refreshing={refreshing} onRefresh={onRefresh}>
      <ScreenHeader
        title="Health Overview"
        emoji="🏥"
        tone="sky"
        subtitle="Platform-wide health analytics"
      />
      {error ? (
        <ErrorState compact message={`Couldn't refresh: ${error}`} onRetry={onRefresh} retrying={refreshing} />
      ) : null}

      {/* ── Top Stats Grid ─────────────────────────────────────── */}
      <View style={styles.statsRow}>
        <StatCard value={totalUsers} label="Total Users" icon="people-outline" tone="sky" countUp index={0} />
        <StatCard value={totalPets} label="Total Pets" icon="paw" tone="mint" countUp index={1} />
      </View>
      <View style={styles.statsRow}>
        <StatCard value={totalHealthChecks} label="Health Checks" icon="pulse" tone="lavender" countUp index={2} />
        <StatCard value={criticalCases} label="Critical Cases" icon="alert-circle-outline" tone="rose" countUp index={3} />
      </View>

      {/* ── AI Prediction Statistics ───────────────────────────── */}
      <SectionTitle title="AI Prediction Statistics" icon="sparkles-outline" />
      <FadeInView index={1}>
        <Card>
          <View style={styles.predStatsHeader}>
            <View style={styles.predStatItem}>
              <Text style={[type.overline, { color: theme.textSecondary }]}>Total Analyses</Text>
              <CountUpText value={toNumber(predictionStats.total) ?? 0} style={[type.display, { color: theme.primary }]} />
              {predictionStats.analyzed != null && predictionStats.total > predictionStats.analyzed ? (
                <Text style={[type.caption, { color: theme.textSecondary }]}>
                  Trends and averages use the latest {predictionStats.analyzed} analyses.
                </Text>
              ) : (
                <Text style={[type.caption, { color: theme.textSecondary }]}>AI checks run on the platform</Text>
              )}
            </View>
            <ConfidenceRing percent={avgConfidence} color={lav.fg} track={lav.bg}>
              <Text style={[type.h3, { color: theme.text }]}>{avgConfidence}%{' '}</Text>
              <Text style={[type.caption, styles.ringLabel, { color: theme.textSecondary }]} numberOfLines={2}>Avg Confidence{' '}</Text>
            </ConfidenceRing>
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

      {/* ── Most Common Trends ─────────────────────────────────── */}
      {(commonDiseases.length > 0 || commonBreeds.length > 0 || commonEmotions.length > 0) && (
        <>
          <SectionTitle title="Most Common" icon="trending-up-outline" />
          <FadeInView index={2}>
            <Card>
              {commonDiseases.length > 0 && (
                <MostCommonRow
                  icon="👁️"
                  tone="rose"
                  category="Disease"
                  name={commonDiseases[0].name}
                  count={commonDiseases[0].count}
                  maxCount={totalHealthChecks || 1}
                />
              )}

              {commonBreeds.length > 0 && (
                <View style={[styles.mcDivider, { borderTopColor: theme.border }]}>
                  <MostCommonRow
                    icon="🐾"
                    tone="mint"
                    category="Breed"
                    name={commonBreeds[0].name}
                    count={commonBreeds[0].count}
                    maxCount={totalHealthChecks || 1}
                  />
                </View>
              )}

              {commonEmotions.length > 0 && (
                <View style={[styles.mcDivider, { borderTopColor: theme.border }]}>
                  <MostCommonRow
                    icon="😺"
                    tone="lavender"
                    category="Emotion"
                    name={commonEmotions[0].name}
                    count={commonEmotions[0].count}
                    maxCount={totalHealthChecks || 1}
                  />
                </View>
              )}
            </Card>
          </FadeInView>
        </>
      )}

      {/* ── Top-5 breakdown per category ────────────────────────── */}
      {TREND_SECTIONS.map((section, si) => (
        <Card key={section.key} index={3 + si}>
          <Text style={[type.title, styles.trendTitle, { color: theme.text }]}>{section.title}</Text>
          {section.items.map((item, i) => (
            <ConditionBar
              key={item.name}
              rank={i + 1}
              condition={item.name}
              count={item.count}
              maxCount={section.max}
              tone={section.tone}
            />
          ))}
        </Card>
      ))}

      {totalHealthChecks === 0 && (
        <EmptyState
          compact
          mascot="paw"
          title="No AI health checks have been run yet."
          message="Trends will appear here once owners start using the AI checks."
        />
      )}

      {/* ── Recent Uploads ─────────────────────────────────────── */}
      {displayedUploads.length > 0 && (
        <>
          <SectionTitle title="Recent Uploads" icon="cloud-upload-outline" />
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
              title={`Show More (${recentList.length})`}
              variant="soft"
              iconRight="arrow-forward"
              fullWidth
              style={styles.showMore}
              onPress={() => navigation.navigate("AllUploads", { uploads: recentList })}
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
  ringLabel: { fontSize: 10, lineHeight: 13, textAlign: "center", maxWidth: 76 },
  statsRow: { flexDirection: "row", gap: 10 },

  predStatsHeader: { flexDirection: "row", alignItems: "center", gap: 16 },
  predStatItem: { flex: 1, gap: 2 },
  typeBars: { gap: 12 },
  typeBarRow: { gap: 6 },
  typeBarLabel: { flexDirection: "row", alignItems: "center", gap: 8 },

  trendTitle: { marginBottom: 12 },
  conditionRow: { marginBottom: 14, gap: 6 },
  conditionInfo: { flexDirection: "row", alignItems: "center", gap: 8 },
  rank: { width: 22, height: 22, borderRadius: 11, alignItems: "center", justifyContent: "center" },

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
});
