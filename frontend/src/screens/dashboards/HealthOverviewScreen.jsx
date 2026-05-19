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

export default function HealthOverviewScreen({ navigation }) {
  const { theme } = useTheme();
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState(null);

  const load = useCallback(async () => {
    try {
      setError(null);
      const res = await adminApi.getHealthOverview();
      setData(res.data.overview);
    } catch (e) {
      setError(e?.response?.data?.message || e.message || "Failed to load");
    }
  }, []);

  useEffect(() => {
    (async () => {
      await load();
      setLoading(false);
    })();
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

  if (error) {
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
    commonConditions = [],
    predictionStats = {},
  } = data || {};

  const maxConditionCount =
    commonConditions.length > 0
      ? Math.max(...commonConditions.map((c) => c.count))
      : 1;

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: theme.background }}
      contentContainerStyle={styles.container}
      refreshControl={
        <RefreshControl refreshing={refreshing} onRefresh={onRefresh} />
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

      {/* ── Most Common Conditions ─────────────────────────────── */}
      {commonConditions.length > 0 && (
        <>
          <Text style={[styles.sectionTitle, { color: theme.text }]}>
            Most Common Detected Conditions
          </Text>
          <Card>
            {commonConditions.map((c, i) => (
              <ConditionBar
                key={i}
                condition={c.condition}
                count={c.count}
                maxCount={maxConditionCount}
              />
            ))}
          </Card>
        </>
      )}

      {/* ── Recent Uploads ─────────────────────────────────────── */}
      {recentUploads.length > 0 && (
        <>
          <Text style={[styles.sectionTitle, { color: theme.text }]}>
            Recent Uploads
          </Text>
          {recentUploads.map((u) => (
            <Card key={u.id} style={styles.uploadCard}>
              <View style={styles.uploadTop}>
                <View
                  style={[
                    styles.uploadTypeBadge,
                    { backgroundColor: "#6366f118" },
                  ]}
                >
                  <Text style={[styles.uploadTypeText, { color: "#6366f1" }]}>
                    {formatType(u.prediction_type)}
                  </Text>
                </View>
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
                  {u.confidence?.toFixed(1)}%
                </Text>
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
});
