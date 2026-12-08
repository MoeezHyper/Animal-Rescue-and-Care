import React, { useState, useCallback, useMemo, useEffect, useRef } from "react";
import { View, Text, StyleSheet, Image } from "react-native";
import { useFocusEffect } from "@react-navigation/native";
import { Ionicons } from "@expo/vector-icons";
import Animated, { FadeIn, useAnimatedStyle, useSharedValue, withSpring } from "react-native-reanimated";
import { useTheme } from "../context/ThemeContext";
import { aiApi } from "../api/index";
import {
  Badge,
  Card,
  Chip,
  EmptyState,
  ErrorState,
  Screen,
  ScreenHeader,
  SegmentedTabs,
  SkeletonList,
} from "../ui";
import { getErrorMessage } from "../api/axiosClient";
import { parseResult, toPercent, parseServerDate } from "./ai/aiHelpers";
import { ScoreBar, confTone } from "./ai/aiUi";

const toNumber = (v) => {
  const n = Number(v);
  return v == null || v === "" || !Number.isFinite(n) ? null : n;
};

// Extra lines shown when a prediction card is expanded.
const getDetailLines = (r) => {
  if (!r) return [];
  const lines = [];
  if (r.severity) lines.push(`Severity: ${r.severity}`);
  if (r.recommendation) lines.push(`💡 ${r.recommendation}`);
  if (r.advice) lines.push(`💡 ${r.advice}`);
  if (r.is_mixed) lines.push("🧬 Possibly a mixed breed");
  const top = Array.isArray(r.top_predictions) ? r.top_predictions : r.top_breeds;
  if (Array.isArray(top) && top.length > 1) {
    const alt = top
      .slice(1, 4)
      .filter((b) => b && b.breed)
      .map((b) => `${b.breed} (${(toPercent(b.confidence) ?? 0).toFixed(0)}%)`);
    if (alt.length) lines.push(`Other matches: ${alt.join(", ")}`);
  }
  const scores = r.all_emotions || r.all_diseases;
  if (scores && typeof scores === "object") {
    const parts = Object.entries(scores)
      .map(([k, v]) => [String(k).replace(/_/g, " "), toPercent(v) ?? 0])
      .filter(([, v]) => v > 0)
      .sort(([, a], [, b]) => b - a)
      .slice(0, 4)
      .map(([k, v]) => `${k} ${v.toFixed(0)}%`);
    if (parts.length > 1) lines.push(`Scores: ${parts.join(" · ")}`);
  }
  return lines;
};

const toTime = (v) => parseServerDate(v)?.getTime() || 0;

const SORT_OPTIONS = [
  { key: "newest", label: "Newest" },
  { key: "oldest", label: "Oldest" },
  { key: "confidence", label: "Confidence" },
];

const TYPE_FILTERS = [
  { key: "all", label: "All", icon: "apps-outline" },
  { key: "emotion", label: "Emotion", icon: "mic-outline" },
  { key: "eye_disease", label: "Eye Disease", icon: "eye-outline" },
  { key: "breed", label: "Breed", icon: "paw-outline" },
];

// Pastel per prediction family (AI = lavender, eye = sky, breed = butter).
const typeTone = (type = "") =>
  String(type).startsWith("eye_disease") ? "sky" : String(type).startsWith("breed") ? "butter" : "lavender";

export default function AllPredictionsScreen({ navigation, route }) {
  const { theme, type, radius } = useTheme();
  const { petId, petName = "Your pet", petSpecies } = route.params || {};
  const speciesKey = String(petSpecies || "").toLowerCase();
  const petEmoji = speciesKey === "dog" ? "🐶" : speciesKey === "cat" ? "🐱" : "🐾";

  const [history, setHistory] = useState([]);
  const [refreshing, setRefreshing] = useState(false);
  const [loading, setLoading] = useState(true);
  const [sortBy, setSortBy] = useState("newest");
  const [filterType, setFilterType] = useState("all");
  const [expandedId, setExpandedId] = useState(null);
  const [error, setError] = useState(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const loadHistory = useCallback(async () => {
    try {
      const res = await aiApi.getHistory({ pet_id: petId });
      if (!mountedRef.current) return;
      setHistory(
        (res?.data?.predictions || []).map((p) => ({
          ...p,
          result: parseResult(p.result),
          confidence: toNumber(p.confidence),
        })),
      );
      setError(null);
    } catch (e) {
      if (mountedRef.current) setError(getErrorMessage(e, "Could not load predictions."));
    }
    if (mountedRef.current) setLoading(false);
  }, [petId]);

  useFocusEffect(
    useCallback(() => {
      loadHistory();
    }, [loadHistory])
  );

  const onRefresh = async () => {
    if (refreshing) return;
    setRefreshing(true);
    await loadHistory();
    if (mountedRef.current) setRefreshing(false);
  };

  const retryLoad = () => {
    setLoading(true);
    loadHistory();
  };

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

  // Server timestamps are UTC; shown in the device's local time.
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

  // Filter + sort
  const filteredAndSorted = useMemo(() => {
    let items = [...history];

    // Filter
    if (filterType !== "all") {
      items = items.filter((h) => h.prediction_type?.startsWith(filterType));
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
  }, [history, sortBy, filterType]);

  // Entrance animation only for the cards of the first populated list. A card
  // keeps its decision while it stays mounted (Card's tree differs with and
  // without an entrance), and cards that mount later — filter changes, retry —
  // appear without replaying the stagger.
  const listShown = !loading && !(error && history.length === 0) && filteredAndSorted.length > 0;
  const entranceRef = useRef({ settled: false, decided: new Map() });
  const shouldAnimate = (key) => {
    const { settled, decided } = entranceRef.current;
    return decided.has(key) ? decided.get(key) : !settled;
  };
  useEffect(() => {
    const next = new Map();
    if (listShown) {
      filteredAndSorted.forEach((h, i) => {
        const key = h.id || String(i);
        next.set(key, shouldAnimate(key));
      });
      entranceRef.current.settled = true;
    }
    entranceRef.current.decided = next;
  });


  return (
    <Screen refreshing={refreshing} onRefresh={onRefresh} pattern>
      <ScreenHeader
        title={`${petName}'s AI Tests`}
        emoji={petEmoji}
        tone="lavender"
        subtitle={`${history.length} prediction${history.length !== 1 ? "s" : ""} total`}
      />

      {/* Sort Controls */}
      <Text style={[type.overline, styles.controlLabel, { color: theme.textSecondary }]}>Sort by</Text>
      <SegmentedTabs options={SORT_OPTIONS} value={sortBy} onChange={setSortBy} />

      {/* Filter Controls */}
      <Text style={[type.overline, styles.controlLabel, { color: theme.textSecondary }]}>
        Filter by type
      </Text>
      <View style={styles.chipRow}>
        {TYPE_FILTERS.map((opt) => (
          <Chip
            key={opt.key}
            label={opt.label}
            icon={filterType === opt.key ? undefined : opt.icon}
            selected={filterType === opt.key}
            onPress={() => setFilterType(opt.key)}
          />
        ))}
      </View>

      {/* Results count */}
      {filterType !== "all" && (
        <Text style={[type.caption, styles.resultCount, { color: theme.textSecondary }]}>
          Showing {filteredAndSorted.length} of {history.length} results
        </Text>
      )}

      {/* A failed refresh keeps the last list but says so. */}
      {!loading && error && history.length > 0 ? (
        <ErrorState compact message={error} onRetry={onRefresh} retrying={refreshing} />
      ) : null}

      {/* Predictions List */}
      {loading ? (
        <SkeletonList count={4} />
      ) : error && history.length === 0 ? (
        <ErrorState message={error} onRetry={retryLoad} />
      ) : filteredAndSorted.length === 0 ? (
        <EmptyState
          mascot={filterType !== "all" ? "cat" : "paw"}
          compact
          title={filterType !== "all" ? "No matching predictions" : "No predictions yet"}
          message={
            filterType !== "all"
              ? "Try a different filter"
              : `Run AI modules to see ${petName}'s results here`
          }
        />
      ) : (
        filteredAndSorted.map((h, i) => {
          const key = h.id || String(i);
          const expanded = expandedId === key;
          const details = expanded ? getDetailLines(h.result) : [];
          const isImage = !String(h.prediction_type || "").startsWith("emotion");
          const tone = typeTone(h.prediction_type);
          const p = theme.pastel[tone];
          const conf = h.confidence;
          const confFraction = conf != null ? (toPercent(conf) ?? 0) / 100 : 0;
          return (
            <Card
              key={key}
              index={shouldAnimate(key) ? i : undefined}
              onPress={() => setExpandedId(expanded ? null : key)}
              accessibilityLabel={`${getTypeLabel(h.prediction_type)}: ${getResultSummary(h)}`}
              accessibilityHint={expanded ? "Collapse details" : "Show details"}
            >
              <View style={styles.histMain}>
                <View style={[styles.typeBubble, { backgroundColor: p.bg, borderRadius: radius.md }]}>
                  <Text style={styles.typeEmoji}>{getTypeIcon(h.prediction_type)}</Text>
                </View>
                <View style={styles.flex1}>
                  <Text style={[type.caption, { color: p.fg }]}>{getTypeLabel(h.prediction_type)}</Text>
                  <Text style={[type.title, { color: theme.text }]} numberOfLines={1}>
                    {getResultSummary(h)}
                  </Text>
                  <Text style={[type.caption, { color: theme.textMuted }]}>{formatDate(h.created_at)}</Text>
                </View>
                {conf != null && (
                  <Badge label={`${conf.toFixed(0)}%`} tone={conf >= 80 ? "mint" : "butter"} />
                )}
                <Chevron open={expanded} color={theme.textMuted} />
              </View>
              {expanded && (
                <Animated.View
                  entering={FadeIn.duration(220)}
                  style={[styles.detailBox, { borderTopColor: theme.border }]}
                >
                  {isImage && h.input_url ? (
                    <Image
                      source={{ uri: h.input_url }}
                      style={[styles.detailImage, { borderRadius: radius.sm }]}
                      resizeMode="cover"
                      accessibilityLabel="Scanned photo"
                    />
                  ) : null}
                  {conf != null ? (
                    <ScoreBar label="Confidence" value={confFraction} tone={confTone(confFraction)} />
                  ) : null}
                  {details.length === 0 ? (
                    <Text style={[type.small, { color: theme.textSecondary }]}>
                      No additional details for this scan.
                    </Text>
                  ) : (
                    details.map((line) => (
                      <View key={line} style={styles.detailRow}>
                        <View style={[styles.detailDot, { backgroundColor: p.fg }]} />
                        <Text style={[type.small, styles.flex1, { color: theme.text }]}>{line}</Text>
                      </View>
                    ))
                  )}
                </Animated.View>
              )}
            </Card>
          );
        })
      )}
    </Screen>
  );
}

// Chevron that springs between "down" and "up".
function Chevron({ open, color }) {
  const rot = useSharedValue(open ? 1 : 0);
  useEffect(() => {
    rot.value = withSpring(open ? 1 : 0, { damping: 16, stiffness: 190 });
  }, [open, rot]);
  const style = useAnimatedStyle(() => ({ transform: [{ rotate: `${rot.value * 180}deg` }] }));
  return (
    <Animated.View style={style}>
      <Ionicons name="chevron-down" size={18} color={color} />
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  flex1: { flex: 1 },
  controlLabel: { marginBottom: 8, marginTop: 8 },
  chipRow: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginBottom: 12 },
  resultCount: { marginBottom: 6 },
  histMain: { flexDirection: "row", alignItems: "center", gap: 12 },
  typeBubble: { width: 46, height: 46, alignItems: "center", justifyContent: "center" },
  typeEmoji: { fontSize: 22 },
  detailBox: { borderTopWidth: StyleSheet.hairlineWidth, marginTop: 12, paddingTop: 12, gap: 8 },
  detailImage: { width: "100%", height: 170, marginBottom: 4 },
  detailRow: { flexDirection: "row", gap: 8 },
  detailDot: { width: 6, height: 6, borderRadius: 3, marginTop: 7 },
});
