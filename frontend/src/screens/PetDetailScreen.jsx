import React, { useState, useEffect, useRef } from "react";
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  TouchableOpacity,
  RefreshControl,
  ActivityIndicator,
} from "react-native";
import { useTheme } from "../context/ThemeContext";
import { aiApi } from "../api/index";
import { Card } from "../components/Card";
import { getCachedAIPet, setCachedAIPet, invalidateAICache } from "../utils/petHealthCache";


export default function PetDetailScreen({ navigation, route }) {
  const { theme } = useTheme();
  const { petId, petName, petSpecies, petBreed } = route.params;
  const petEmoji = petSpecies === "Dog" ? "🐶" : "🐱";

  const [history, setHistory] = useState([]);
  const [refreshing, setRefreshing] = useState(false);
  const [loadingHistory, setLoadingHistory] = useState(true);
  const [isCacheMiss, setIsCacheMiss] = useState(false);
  // petBreed can be updated live after a breed scan — start from route params
  const [livePetBreed, setLivePetBreed] = useState(petBreed || null);

  // Use a ref so the listener always calls the latest version of loadHistory
  // without needing to re-register on every render.
  const loadHistoryRef = useRef(null);

  // Register a 'focus' listener — fires every time this screen becomes active,
  // including when the user presses Back from any scan screen in the same stack.
  useEffect(() => {
    const unsubscribe = navigation.addListener('focus', () => {
      invalidateAICache(petId);
      if (loadHistoryRef.current) {
        loadHistoryRef.current({ forceRefresh: true });
      }
    });
    return unsubscribe;
  }, [navigation, petId]);

  const loadHistory = async ({ forceRefresh = false } = {}) => {
    // ── 1. Try per-pet cache first (only when NOT force-refreshing) ────
    if (!forceRefresh) {
      const cached = await getCachedAIPet(petId);
      if (cached !== null) {
        setHistory(cached);
        setLoadingHistory(false);
        setIsCacheMiss(false);
        return;
      }
    }

    // ── 2. forceRefresh — show spinner & fetch fresh data from backend ─
    setIsCacheMiss(true);
    setLoadingHistory(true);
    try {
      const res = await aiApi.getHistory({ pet_id: petId });
      const fresh = res.data.predictions || [];
      setHistory(fresh);
      setCachedAIPet(petId, fresh);

      // Auto-update breed from latest breed prediction so it appears immediately
      const latestBreed = fresh.find(p => p.prediction_type?.startsWith('breed'));
      if (latestBreed?.result?.breed) {
        setLivePetBreed(latestBreed.result.breed);
      }
    } catch (e) {}
    setLoadingHistory(false);
  };

  // Keep the ref in sync with the latest closure on every render.
  loadHistoryRef.current = loadHistory;


  const onRefresh = async () => {
    setRefreshing(true);
    await loadHistory({ forceRefresh: true });
    setRefreshing(false);
  };


  const isCat = petSpecies === "Cat";
  const AI_MODULES = [
    {
      emoji: isCat ? "🐱" : "🐶",
      label: `${petSpecies} Emotion Detection`,
      screen: isCat ? "EmotionDetectionCat" : "EmotionDetectionDog",
      desc: `Analyze ${petName}'s sounds to detect emotions`,
      color: "#dbeafe",
    },
    {
      emoji: "👁️",
      label: `${petSpecies} Eye Disease Scan`,
      screen: isCat ? "EyeDiseaseCat" : "EyeDiseaseDog",
      desc: `Detect eye conditions from ${petName}'s photos`,
      color: "#ede9fe",
    },
    {
      emoji: "🐾",
      label: `${petSpecies} Breed Identification`,
      screen: isCat ? "BreedDetectionCat" : "BreedDetectionDog",
      desc: `Identify ${petName}'s breed`,
      color: "#fef3c7",
    },
  ];

  const getTypeIcon = (type) =>
    ({
      emotion: "😺",
      emotion_cat: "🐱",
      emotion_dog: "🐶",
      eye_disease: "👁️",
      eye_disease_cat: "👁️",
      eye_disease_dog: "👁️",
      breed: "🐾",
      breed_cat: "🐱",
      breed_dog: "🐶",
    })[type] || "🤖";

  const getTypeLabel = (type) =>
    ({
      emotion: "Emotion",
      emotion_cat: "Cat Emotion",
      emotion_dog: "Dog Emotion",
      eye_disease: "Eye Disease",
      eye_disease_cat: "Cat Eye Disease",
      eye_disease_dog: "Dog Eye Disease",
      breed: "Breed",
      breed_cat: "Cat Breed",
      breed_dog: "Dog Breed",
    })[type] || type;

  const getResultSummary = (prediction) => {
    const r = prediction.result;
    if (!r) return "See result";
    return r.emotion || r.disease || r.breed || "See result";
  };

  // Compute health status from latest AI predictions
  const getHealthStatus = () => {
    // Check last eye disease scan
    const lastEyeScan = history.find((h) =>
      h.prediction_type?.startsWith("eye_disease")
    );
    if (lastEyeScan?.result?.disease) {
      const disease = lastEyeScan.result.disease.toLowerCase();
      if (disease !== "healthy") {
        return { label: "Critical", color: "#fecaca", textColor: "#991b1b", emoji: "🔴" };
      }
    }

    // Check last emotion scan
    const lastEmotionScan = history.find((h) =>
      h.prediction_type?.startsWith("emotion")
    );
    if (lastEmotionScan?.result?.emotion) {
      const emotion = lastEmotionScan.result.emotion.toLowerCase();
      if (emotion === "angry" || emotion === "distressed") {
        return { label: "Needs Attention", color: "#fef3c7", textColor: "#92400e", emoji: "🟡" };
      }
    }

    return { label: "Healthy", color: "#d1fae5", textColor: "#065f46", emoji: "🟢" };
  };

  const healthStatus = getHealthStatus();

  const formatDate = (dateStr) => {
    if (!dateStr) return "";
    const d = new Date(dateStr);
    const now = new Date();
    const diffMs = now - d;
    const diffMins = Math.floor(diffMs / 60000);
    if (diffMins < 1) return "Just now";
    if (diffMins < 60) return `${diffMins}m ago`;
    const diffHrs = Math.floor(diffMins / 60);
    if (diffHrs < 24) return `${diffHrs}h ago`;
    const diffDays = Math.floor(diffHrs / 24);
    if (diffDays < 7) return `${diffDays}d ago`;
    return d.toLocaleDateString();
  };

  if (loadingHistory && isCacheMiss) {
    return (
      <View
        style={[
          styles.loadingContainer,
          { backgroundColor: theme.background },
        ]}
      >
        <ActivityIndicator size="large" color={theme.primary} />
        <Text style={[styles.loadingText, { color: theme.textSecondary }]}>
          Loading pet details...
        </Text>
      </View>
    );
  }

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
    >
      {/* Header */}
      <TouchableOpacity onPress={() => navigation.goBack()}>
        <Text style={[styles.back, { color: theme.primary }]}>← Back</Text>
      </TouchableOpacity>

      {/* Pet Info Header */}
      <View style={styles.petHeader}>
        <Text style={styles.petHeaderEmoji}>{petEmoji}</Text>
        <View style={styles.petHeaderInfo}>
          <View style={styles.nameRow}>
            <Text style={[styles.petHeaderName, { color: theme.text }]}>
              {petName}
            </Text>
            <View
              style={[
                styles.healthBadge,
                { backgroundColor: healthStatus.color },
              ]}
            >
              <Text style={styles.healthBadgeEmoji}>{healthStatus.emoji}</Text>
              <Text
                style={[
                  styles.healthBadgeText,
                  { color: healthStatus.textColor },
                ]}
              >
                {healthStatus.label}
              </Text>
            </View>
          </View>
          <View style={{ flexDirection: "row", gap: 8, marginTop: 4 }}>
            <View
              style={[
                styles.speciesBadge,
                {
                  backgroundColor:
                    petSpecies === "Dog" ? "#fef3c7" : "#dbeafe",
                },
              ]}
            >
              <Text
                style={[
                  styles.speciesBadgeText,
                  {
                    color: petSpecies === "Dog" ? "#b45309" : "#1d4ed8",
                  },
                ]}
              >
                {petSpecies || "Pet"}
              </Text>
            </View>
            {livePetBreed && (
              <View
                style={[
                  styles.speciesBadge,
                  {
                    backgroundColor: theme.primaryLight,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.speciesBadgeText,
                    {
                      color: theme.primary,
                    },
                  ]}
                >
                  {livePetBreed}
                </Text>
              </View>
            )}
          </View>
        </View>
      </View>

      {/* Stats */}
      <View style={styles.statsRow}>
        <Card style={styles.statCard}>
          <Text style={[styles.statEmoji, { color: theme.primary }]}>⛶</Text>
          <Text style={[styles.statNum, { color: theme.text }]}>
            {history.length}
          </Text>
          <Text style={[styles.statLabel, { color: theme.textSecondary }]}>
            Total Scans
          </Text>
        </Card>
        <Card style={styles.statCard}>
          <Text style={[styles.statEmoji, { color: theme.primary }]}>✓</Text>
          <Text style={[styles.statNum, { color: theme.text }]}>
            {history.filter((h) => h.confidence >= 80).length}
          </Text>
          <Text style={[styles.statLabel, { color: theme.textSecondary }]}>
            High Confidence
          </Text>
        </Card>
      </View>

      {/* AI Health Modules */}
      <Text style={[styles.sectionTitle, { color: theme.text }]}>
        AI Health Modules
      </Text>
      {AI_MODULES.map((mod, i) => (
        <TouchableOpacity
          key={i}
          onPress={() =>
            navigation.navigate(mod.screen, {
              petId,
              petName,
              petSpecies,
            })
          }
          activeOpacity={0.8}
        >
          <Card style={[styles.moduleCard, { backgroundColor: mod.color }]}>
            <Text style={styles.moduleEmoji}>{mod.emoji}</Text>
            <View style={{ flex: 1 }}>
              <Text style={[styles.moduleName, { color: "#0f172a" }]}>
                {mod.label}
              </Text>
              <Text style={[styles.moduleDesc, { color: "#334155" }]}>
                {mod.desc}
              </Text>
            </View>
            <Text style={{ color: "#64748b", fontSize: 18 }}>→</Text>
          </Card>
        </TouchableOpacity>
      ))}

      {/* Recent AI Predictions */}
      <Text style={[styles.sectionTitle, { color: theme.text }]}>
        Recent AI Predictions
      </Text>
      {loadingHistory ? (
        <Card style={styles.emptyCard}>
          {isCacheMiss && (
            <ActivityIndicator
              size="small"
              color={theme.primary}
              style={{ marginBottom: 12 }}
            />
          )}
          <Text style={[styles.emptyText, { color: theme.textSecondary }]}>
            Loading predictions...
          </Text>
        </Card>
      ) : history.length === 0 ? (
        <Card style={styles.emptyCard}>
          <Text style={styles.emptyEmoji}>📊</Text>
          <Text style={[styles.emptyTitle, { color: theme.text }]}>
            No predictions yet
          </Text>
          <Text style={[styles.emptyText, { color: theme.textSecondary }]}>
            Use an AI module above to analyze {petName}'s health
          </Text>
        </Card>
      ) : (
        <Card style={styles.predictionsCard}>
          {history.slice(0, 3).map((h, i) => (
            <View
              key={h.id || i}
              style={[
                styles.histRow,
                i > 0 && {
                  borderTopWidth: 1,
                  borderTopColor: theme.border,
                  paddingTop: 12,
                  marginTop: 12,
                },
              ]}
            >
              <Text style={styles.histEmoji}>
                {getTypeIcon(h.prediction_type)}
              </Text>
              <View style={{ flex: 1 }}>
                <Text style={[styles.histType, { color: theme.text }]}>
                  {getTypeLabel(h.prediction_type)}
                </Text>
                <Text
                  style={[styles.histResult, { color: theme.textSecondary }]}
                >
                  {getResultSummary(h)}
                </Text>
                <Text style={[styles.histDate, { color: theme.textSecondary }]}>
                  {formatDate(h.created_at)}
                </Text>
              </View>
              {h.confidence != null && (
                <View
                  style={[
                    styles.confBadge,
                    {
                      backgroundColor:
                        h.confidence >= 80 ? "#d1fae5" : "#fef3c7",
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.confText,
                      {
                        color: h.confidence >= 80 ? "#065f46" : "#92400e",
                      },
                    ]}
                  >
                    {h.confidence?.toFixed(0)}%
                  </Text>
                </View>
              )}
            </View>
          ))}
          {history.length >= 1 && (
            <TouchableOpacity
              style={[
                styles.showMoreInlineBtn,
                {
                  borderTopWidth: 1,
                  borderTopColor: theme.border,
                  paddingTop: 12,
                  marginTop: 12,
                },
              ]}
              onPress={() =>
                navigation.navigate("AllPredictions", {
                  petId,
                  petName,
                  petSpecies,
                })
              }
              activeOpacity={0.7}
            >
              <Text style={[styles.showMoreText, { color: theme.primary, textAlign: "center" }]}>
                View Details →
              </Text>
            </TouchableOpacity>
          )}
        </Card>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { padding: 20, paddingTop: 60, paddingBottom: 40 },
  back: { fontSize: 15, fontWeight: "600", marginBottom: 12 },

  // Pet header
  petHeader: {
    flexDirection: "row",
    alignItems: "center",
    marginBottom: 20,
    gap: 14,
  },
  petHeaderEmoji: { fontSize: 48 },
  petHeaderInfo: { flex: 1 },
  nameRow: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 10,
    marginBottom: 6,
  },
  petHeaderName: { fontSize: 26, fontWeight: "900" },
  healthBadge: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 20,
    gap: 4,
  },
  healthBadgeEmoji: { fontSize: 10 },
  healthBadgeText: { fontSize: 11, fontWeight: "700" },
  speciesBadge: {
    alignSelf: "flex-start",
    paddingHorizontal: 12,
    paddingVertical: 4,
    borderRadius: 20,
  },
  speciesBadgeText: { fontSize: 12, fontWeight: "700" },

  // Stats
  statsRow: { flexDirection: "row", gap: 10, marginBottom: 24 },
  statCard: { flex: 1, alignItems: "center", paddingVertical: 16 },
  statEmoji: { fontSize: 22, marginBottom: 4 },
  statNum: { fontSize: 20, fontWeight: "800" },
  statLabel: { fontSize: 11, marginTop: 2 },

  // Section
  sectionTitle: {
    fontSize: 17,
    fontWeight: "700",
    marginBottom: 12,
    marginTop: 4,
  },

  // Modules
  moduleCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
    marginBottom: 10,
    borderWidth: 0,
  },
  moduleEmoji: { fontSize: 32 },
  moduleName: { fontSize: 15, fontWeight: "700" },
  moduleDesc: { fontSize: 12, marginTop: 2 },

  // Empty
  emptyCard: { alignItems: "center", padding: 24 },
  emptyEmoji: { fontSize: 40, marginBottom: 8 },
  emptyTitle: { fontSize: 15, fontWeight: "700", marginBottom: 4 },
  emptyText: { fontSize: 13, textAlign: "center" },

  // History
  predictionsCard: {
    padding: 16,
  },
  histRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  histEmoji: { fontSize: 26 },
  histType: { fontSize: 13, fontWeight: "700" },
  histResult: { fontSize: 12, marginTop: 2 },
  histDate: { fontSize: 10, marginTop: 2, fontStyle: "italic" },
  confBadge: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: 20 },
  confText: { fontSize: 12, fontWeight: "700" },

  // Show More
  showMoreInlineBtn: {
    alignItems: "center",
    justifyContent: "center",
  },
  showMoreText: { fontSize: 14, fontWeight: "700" },
  loadingContainer: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "transparent",
    gap: 14,
  },
  loadingText: {
    fontSize: 14,
    fontWeight: "600",
    marginTop: 8,
  },
});
