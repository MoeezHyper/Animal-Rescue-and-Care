import React, { useEffect, useState, useCallback } from "react";
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  RefreshControl,
  TouchableOpacity,
  Animated,
  Dimensions,
  ActivityIndicator,
} from "react-native";
import { useTheme } from "../../context/ThemeContext";
import { adminApi } from "../../api/index";
import { Card } from "../../components/Card";

const { width: SCREEN_WIDTH } = Dimensions.get("window");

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

// ── Animated stat card ────────────────────────────────────────────────────────
const StatCard = ({ emoji, value, label, color, delay = 0 }) => {
  const { theme } = useTheme();
  const fadeAnim = React.useRef(new Animated.Value(0)).current;
  const slideAnim = React.useRef(new Animated.Value(24)).current;

  useEffect(() => {
    Animated.parallel([
      Animated.timing(fadeAnim, {
        toValue: 1,
        duration: 500,
        delay,
        useNativeDriver: true,
      }),
      Animated.timing(slideAnim, {
        toValue: 0,
        duration: 500,
        delay,
        useNativeDriver: true,
      }),
    ]).start();
  }, []);

  return (
    <Animated.View
      style={[
        styles.statCard,
        {
          backgroundColor: theme.card,
          borderColor: theme.border,
          opacity: fadeAnim,
          transform: [{ translateY: slideAnim }],
        },
      ]}
    >
      <View
        style={[
          styles.statEmojiWrap,
          { backgroundColor: color + "18" },
        ]}
      >
        <Text style={styles.statEmoji}>{emoji}</Text>
      </View>
      <Text style={[styles.statValue, { color: theme.text }]}>{value}</Text>
      <Text style={[styles.statLabel, { color: theme.textSecondary }]}>
        {label}
      </Text>
    </Animated.View>
  );
};

// ── Progress bar for condition frequency ──────────────────────────────────────
const ConditionBar = ({ condition, count, maxCount }) => {
  const { theme } = useTheme();
  const widthAnim = React.useRef(new Animated.Value(0)).current;
  const fraction = maxCount > 0 ? count / maxCount : 0;

  useEffect(() => {
    Animated.timing(widthAnim, {
      toValue: fraction,
      duration: 800,
      delay: 200,
      useNativeDriver: false,
    }).start();
  }, [fraction]);

  const barWidth = widthAnim.interpolate({
    inputRange: [0, 1],
    outputRange: ["0%", "100%"],
  });

  return (
    <View style={styles.conditionRow}>
      <View style={styles.conditionInfo}>
        <Text
          style={[styles.conditionName, { color: theme.text }]}
          numberOfLines={1}
        >
          {condition}
        </Text>
        <Text style={[styles.conditionCount, { color: theme.textSecondary }]}>
          {count}
        </Text>
      </View>
      <View
        style={[styles.conditionBarBg, { backgroundColor: theme.border }]}
      >
        <Animated.View
          style={[
            styles.conditionBarFill,
            {
              width: barWidth,
              backgroundColor: "#6366f1",
            },
          ]}
        />
      </View>
    </View>
  );
};

const MostCommonRow = ({ icon, category, name, count, maxCount }) => {
  const { theme } = useTheme();
  const widthAnim = React.useRef(new Animated.Value(0)).current;
  const fraction = maxCount > 0 ? count / maxCount : 0;

  React.useEffect(() => {
    Animated.timing(widthAnim, {
      toValue: fraction,
      duration: 800,
      delay: 200,
      useNativeDriver: false,
    }).start();
  }, [fraction]);

  const barWidth = widthAnim.interpolate({
    inputRange: [0, 1],
    outputRange: ["0%", "100%"],
  });

  const getBgColor = () => {
    if (category === "Disease") return "#ef444415";
    if (category === "Breed") return "#22c55e15";
    return "#3b82f615";
  };

  return (
    <View style={styles.mcRow}>
      <View style={[styles.mcIconCol, { backgroundColor: getBgColor() }]}>
        <Text style={styles.mcIcon}>{icon}</Text>
      </View>
      <View style={{ flex: 1 }}>
        <View style={styles.mcMetaRow}>
          <Text style={[styles.mcCategory, { color: theme.textSecondary }]}>
            {category}
          </Text>
          <Text style={[styles.mcCount, { color: theme.primary }]}>
            {count} check{count !== 1 ? "s" : ""}
          </Text>
        </View>
        <Text style={[styles.mcName, { color: theme.text }]} numberOfLines={1}>
          {name}
        </Text>
        <View style={[styles.mcBarBg, { backgroundColor: theme.border }]}>
          <Animated.View
            style={[
              styles.mcBarFill,
              {
                width: barWidth,
                backgroundColor: theme.primary,
              },
            ]}
          />
        </View>
      </View>
    </View>
  );
};

export default function HealthOverviewScreen({ navigation }) {
  const { theme } = useTheme();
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
      setError(e?.response?.data?.message || e.message || "Failed to load");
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
    setRefreshing(true);
    await load();
    setRefreshing(false);
  };

  if (loading) {
    return (
      <View
        style={[
          styles.center,
          { backgroundColor: theme.background, flex: 1 },
        ]}
      >
        <ActivityIndicator size="large" color={theme.primary} />
        <Text style={[styles.loadingText, { color: theme.textSecondary }]}>
          Loading health overview…
        </Text>
      </View>
    );
  }

  if (error && !data) {
    return (
      <View
        style={[
          styles.center,
          { backgroundColor: theme.background, flex: 1 },
        ]}
      >
        <Text style={{ color: theme.error, fontSize: 16, marginBottom: 12 }}>
          {error}
        </Text>
        <TouchableOpacity
          onPress={async () => {
            setLoading(true);
            await load();
            setLoading(false);
          }}
          style={[styles.retryBtn, { borderColor: theme.primary }]}
        >
          <Text style={{ color: theme.primary, fontWeight: "700" }}>Retry</Text>
        </TouchableOpacity>
      </View>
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
    { key: "disease", title: "👁️ Eye Conditions", items: commonDiseases, max: maxDiseaseCount },
    { key: "breed", title: "🐾 Breeds", items: commonBreeds, max: maxBreedCount },
    { key: "emotion", title: "😺 Emotions", items: commonEmotions, max: maxEmotionCount },
  ].filter((section) => section.items.length > 1);

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: theme.background }}
      contentContainerStyle={styles.container}
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          onRefresh={onRefresh}
          tintColor={theme.primary}
        />
      }
      showsVerticalScrollIndicator={false}
    >
      {/* ── Header ─────────────────────────────────────────────── */}
      <View style={styles.header}>
        <TouchableOpacity
          onPress={() => navigation.goBack()}
          hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
        >
          <Text style={[styles.backBtn, { color: theme.primary }]}>
            ← Back
          </Text>
        </TouchableOpacity>
        <Text style={[styles.title, { color: theme.text }]}>
          Health Overview
        </Text>
        <Text style={[styles.subtitle, { color: theme.textSecondary }]}>
          Platform-wide health analytics
        </Text>
        {error ? (
          <Text style={{ color: theme.error, fontSize: 12, marginTop: 6 }}>
            Couldn't refresh: {error}
          </Text>
        ) : null}
      </View>

      {/* ── Top Stats Grid ─────────────────────────────────────── */}
      <View style={styles.statsGrid}>
        <StatCard
          emoji="👥"
          value={totalUsers}
          label="Total Users"
          color="#3b82f6"
          delay={0}
        />
        <StatCard
          emoji="🐾"
          value={totalPets}
          label="Total Pets"
          color="#22c55e"
          delay={80}
        />
        <StatCard
          emoji="🩺"
          value={totalHealthChecks}
          label="Health Checks"
          color="#8b5cf6"
          delay={160}
        />
        <StatCard
          emoji="🚨"
          value={criticalCases}
          label="Critical Cases"
          color="#ef4444"
          delay={240}
        />
      </View>

      {/* ── AI Prediction Statistics ───────────────────────────── */}
      <Text style={[styles.sectionTitle, { color: theme.text }]}>
        AI Prediction Statistics
      </Text>
      <Card style={styles.predStatsCard}>
        <View style={styles.predStatsHeader}>
          <View style={styles.predStatItem}>
            <Text style={[styles.predStatValue, { color: theme.primary }]}>
              {predictionStats.total || 0}
            </Text>
            <Text
              style={[styles.predStatLabel, { color: theme.textSecondary }]}
            >
              Total Analyses
            </Text>
          </View>
          <View
            style={[styles.predStatDivider, { backgroundColor: theme.border }]}
          />
          <View style={styles.predStatItem}>
            <Text style={[styles.predStatValue, { color: "#f59e0b" }]}>
              {predictionStats.avgConfidence || 0}%
            </Text>
            <Text
              style={[styles.predStatLabel, { color: theme.textSecondary }]}
            >
              Avg Confidence
            </Text>
          </View>
        </View>
        {predictionStats.analyzed != null &&
          predictionStats.total > predictionStats.analyzed && (
            <Text style={[styles.windowNote, { color: theme.textSecondary }]}>
              Trends and averages use the latest {predictionStats.analyzed} analyses.
            </Text>
          )}
        {(predictionStats.byType || []).length > 0 && (
          <View style={styles.typeChips}>
            {predictionStats.byType.map((item, i) => (
              <View
                key={i}
                style={[
                  styles.typeChip,
                  { backgroundColor: theme.primaryLight, borderColor: theme.border },
                ]}
              >
                <Text
                  style={[styles.typeChipText, { color: theme.text }]}
                  numberOfLines={1}
                >
                  {formatType(item.type)}
                </Text>
                <Text
                  style={[styles.typeChipCount, { color: theme.primary }]}
                >
                  {item.count}
                </Text>
              </View>
            ))}
          </View>
        )}
      </Card>

      {/* ── Most Common Trends ─────────────────────────────────── */}
      {(commonDiseases.length > 0 || commonBreeds.length > 0 || commonEmotions.length > 0) && (
        <>
          <Text style={[styles.sectionTitle, { color: theme.text }]}>
            Most Common
          </Text>
          <Card style={styles.mcCardContainer}>
            {commonDiseases.length > 0 && (
              <MostCommonRow
                icon="👁️"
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
                  category="Emotion"
                  name={commonEmotions[0].name}
                  count={commonEmotions[0].count}
                  maxCount={totalHealthChecks || 1}
                />
              </View>
            )}
          </Card>
        </>
      )}

      {/* ── Top-5 breakdown per category ────────────────────────── */}
      {TREND_SECTIONS.map((section) => (
        <Card key={section.key} style={styles.trendCard}>
          <Text style={[styles.trendTitle, { color: theme.text }]}>
            {section.title}
          </Text>
          {section.items.map((item) => (
            <ConditionBar
              key={item.name}
              condition={item.name}
              count={item.count}
              maxCount={section.max}
            />
          ))}
        </Card>
      ))}

      {totalHealthChecks === 0 && (
        <Card style={styles.trendCard}>
          <Text style={{ color: theme.textSecondary, textAlign: "center" }}>
            No AI health checks have been run yet.
          </Text>
        </Card>
      )}

      {/* ── Recent Uploads ─────────────────────────────────────── */}
      {displayedUploads.length > 0 && (
        <>
          <Text style={[styles.sectionTitle, { color: theme.text }]}>
            Recent Uploads
          </Text>
          {displayedUploads.map((u) => (
            <Card key={u.id} style={styles.uploadCard}>
              <View style={styles.uploadTop}>
                <View
                  style={[
                    styles.uploadTypeBadge,
                    { backgroundColor: theme.primaryLight || "#6366f118" },
                  ]}
                >
                  <Text style={[styles.uploadTypeText, { color: theme.primary }]}>
                    {formatType(u.prediction_type)}
                  </Text>
                </View>
                {u.confidence != null && (
                  <Text
                    style={[
                      styles.uploadConfidence,
                      {
                        color:
                          u.confidence >= 70
                            ? "#22c55e"
                            : u.confidence >= 40
                            ? "#f59e0b"
                            : "#ef4444",
                      },
                    ]}
                  >
                    {u.confidence.toFixed(1)}%
                  </Text>
                )}
              </View>
              <Text style={[styles.uploadResult, { color: theme.text }]}>
                {u.result_summary}
              </Text>
              <Text
                style={[styles.uploadDate, { color: theme.textSecondary }]}
              >
                {new Date(u.created_at).toLocaleDateString("en-US", {
                  month: "short",
                  day: "numeric",
                  year: "numeric",
                  hour: "2-digit",
                  minute: "2-digit",
                })}
              </Text>
            </Card>
          ))}
          {recentList.length > 3 && (
            <TouchableOpacity
              onPress={() => navigation.navigate("AllUploads", { uploads: recentList })}
              style={[
                styles.showMoreBtn,
                {
                  borderColor: theme.primary,
                  backgroundColor: theme.primaryLight || theme.primary + "12",
                },
              ]}
            >
              <Text style={[styles.showMoreText, { color: theme.primary }]}>
                Show More ({recentList.length})
              </Text>
            </TouchableOpacity>
          )}
        </>
      )}

      <View style={{ height: 40 }} />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { padding: 20, paddingTop: 56, paddingBottom: 40 },
  center: { alignItems: "center", justifyContent: "center" },
  loadingText: { marginTop: 12, fontSize: 14 },
  showMoreBtn: {
    marginTop: 12,
    marginHorizontal: 4,
    paddingVertical: 14,
    borderRadius: 12,
    borderWidth: 1.5,
    alignItems: "center",
    justifyContent: "center",
  },
  showMoreText: {
    fontSize: 14,
    fontWeight: "700",
  },
  retryBtn: {
    paddingHorizontal: 24,
    paddingVertical: 10,
    borderRadius: 10,
    borderWidth: 1.5,
  },

  /* Header */
  header: { marginBottom: 24 },
  backBtn: { fontSize: 15, fontWeight: "700", marginBottom: 12 },
  title: { fontSize: 26, fontWeight: "900", letterSpacing: -0.5 },
  subtitle: { fontSize: 13, marginTop: 4 },

  /* Stats Grid */
  statsGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    marginHorizontal: -6,
    marginBottom: 8,
  },
  statCard: {
    width: (SCREEN_WIDTH - 52) / 2,
    marginHorizontal: 6,
    marginBottom: 12,
    borderRadius: 18,
    padding: 18,
    borderWidth: 1,
    elevation: 2,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.06,
    shadowRadius: 8,
  },
  statEmojiWrap: {
    width: 44,
    height: 44,
    borderRadius: 14,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 12,
  },
  statEmoji: { fontSize: 22 },
  statValue: { fontSize: 28, fontWeight: "900", letterSpacing: -0.5 },
  statLabel: { fontSize: 12, fontWeight: "600", marginTop: 2 },

  /* Section titles */
  sectionTitle: {
    fontSize: 17,
    fontWeight: "800",
    marginTop: 20,
    marginBottom: 12,
  },

  /* Prediction stats card */
  predStatsCard: { paddingVertical: 20 },
  predStatsHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-around",
    marginBottom: 16,
  },
  predStatItem: { alignItems: "center", flex: 1 },
  predStatValue: { fontSize: 28, fontWeight: "900" },
  predStatLabel: { fontSize: 11, fontWeight: "600", marginTop: 2 },
  predStatDivider: { width: 1, height: 40, marginHorizontal: 8 },

  typeChips: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
    paddingHorizontal: 4,
  },
  typeChip: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 10,
    borderWidth: 1,
    gap: 6,
  },
  typeChipText: { fontSize: 12, fontWeight: "600" },
  typeChipCount: { fontSize: 13, fontWeight: "800" },

  windowNote: { fontSize: 11, textAlign: "center", marginBottom: 12, fontStyle: "italic" },
  trendCard: { padding: 16, borderRadius: 18, marginBottom: 8 },
  trendTitle: { fontSize: 14, fontWeight: "800", marginBottom: 12 },

  /* Condition bars */
  conditionRow: { marginBottom: 14 },
  conditionInfo: {
    flexDirection: "row",
    justifyContent: "space-between",
    marginBottom: 4,
  },
  conditionName: { fontSize: 13, fontWeight: "700", flex: 1 },
  conditionCount: { fontSize: 13, fontWeight: "700", marginLeft: 8 },
  conditionBarBg: {
    height: 8,
    borderRadius: 4,
    overflow: "hidden",
  },
  conditionBarFill: {
    height: 8,
    borderRadius: 4,
  },

  /* Upload cards */
  uploadCard: { marginBottom: 2 },
  uploadTop: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: 6,
  },
  uploadTypeBadge: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 8,
  },
  uploadTypeText: { fontSize: 11, fontWeight: "700" },
  uploadConfidence: { fontSize: 15, fontWeight: "800" },
  uploadResult: { fontSize: 15, fontWeight: "700", marginBottom: 4 },
  uploadDate: { fontSize: 11 },

  /* Most Common Section */
  mcCardContainer: {
    padding: 16,
    borderRadius: 18,
    elevation: 3,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.05,
    shadowRadius: 8,
    marginBottom: 8,
  },
  mcRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 16,
    paddingVertical: 4,
  },
  mcIconCol: {
    width: 44,
    height: 44,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
  },
  mcIcon: {
    fontSize: 22,
  },
  mcMetaRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: 2,
  },
  mcCategory: {
    fontSize: 11,
    fontWeight: "800",
    textTransform: "uppercase",
    letterSpacing: 0.5,
  },
  mcCount: {
    fontSize: 12,
    fontWeight: "700",
  },
  mcName: {
    fontSize: 16,
    fontWeight: "800",
    marginBottom: 8,
  },
  mcBarBg: {
    height: 6,
    borderRadius: 3,
    overflow: "hidden",
  },
  mcBarFill: {
    height: 6,
    borderRadius: 3,
  },
  mcDivider: {
    borderTopWidth: 1,
    marginTop: 12,
    paddingTop: 12,
  },
});
