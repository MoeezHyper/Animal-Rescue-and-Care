import React, { useState, useCallback, useMemo } from "react";
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  TouchableOpacity,
  RefreshControl,
  ActivityIndicator,
} from "react-native";
import { useFocusEffect } from "@react-navigation/native";
import { useTheme } from "../context/ThemeContext";
import { aiApi } from "../api/index";
import { Card } from "../components/Card";

const SORT_OPTIONS = [
  { key: "newest", label: "Newest" },
  { key: "oldest", label: "Oldest" },
  { key: "confidence", label: "Confidence" },
];

const TYPE_FILTERS = [
  { key: "all", label: "All" },
  { key: "emotion", label: "Emotion" },
  { key: "eye_disease", label: "Eye Disease" },
  { key: "breed", label: "Breed" },
];

export default function AllPredictionsScreen({ navigation, route }) {
  const { theme } = useTheme();
  const { petId, petName, petSpecies } = route.params;
  const petEmoji = petSpecies === "Dog" ? "🐶" : "🐱";

  const [history, setHistory] = useState([]);
  const [refreshing, setRefreshing] = useState(false);
  const [loading, setLoading] = useState(true);
  const [sortBy, setSortBy] = useState("newest");
  const [filterType, setFilterType] = useState("all");

  useFocusEffect(
    useCallback(() => {
      loadHistory();
    }, [petId])
  );

  const loadHistory = async () => {
    try {
      const res = await aiApi.getHistory({ pet_id: petId });
      setHistory(res.data.predictions || []);
    } catch (e) {}
    setLoading(false);
  };

  const onRefresh = async () => {
    setRefreshing(true);
    await loadHistory();
    setRefreshing(false);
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

  const formatDate = (dateStr) => {
    if (!dateStr) return "";
    const d = new Date(dateStr);
    return d.toLocaleDateString("en-US", {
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
      items.sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
    } else if (sortBy === "oldest") {
      items.sort((a, b) => new Date(a.created_at) - new Date(b.created_at));
    } else if (sortBy === "confidence") {
      items.sort((a, b) => (b.confidence || 0) - (a.confidence || 0));
    }

    return items;
  }, [history, sortBy, filterType]);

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

      <View style={styles.headerRow}>
        <Text style={styles.headerEmoji}>{petEmoji}</Text>
        <View style={{ flex: 1 }}>
          <Text style={[styles.title, { color: theme.text }]}>
            {petName}'s AI Tests
          </Text>
          <Text style={[styles.subtitle, { color: theme.textSecondary }]}>
            {history.length} prediction{history.length !== 1 ? "s" : ""} total
          </Text>
        </View>
      </View>

      {/* Sort Controls */}
      <Text style={[styles.controlLabel, { color: theme.textSecondary }]}>
        Sort by
      </Text>
      <View style={styles.chipRow}>
        {SORT_OPTIONS.map((opt) => (
          <TouchableOpacity
            key={opt.key}
            onPress={() => setSortBy(opt.key)}
            style={[
              styles.chip,
              {
                backgroundColor:
                  sortBy === opt.key ? theme.primary : theme.card,
                borderColor:
                  sortBy === opt.key ? theme.primary : theme.border,
              },
            ]}
          >
            <Text
              style={[
                styles.chipText,
                {
                  color: sortBy === opt.key ? "#fff" : theme.textSecondary,
                },
              ]}
            >
              {opt.label}
            </Text>
          </TouchableOpacity>
        ))}
      </View>

      {/* Filter Controls */}
      <Text style={[styles.controlLabel, { color: theme.textSecondary }]}>
        Filter by type
      </Text>
      <View style={styles.chipRow}>
        {TYPE_FILTERS.map((opt) => (
          <TouchableOpacity
            key={opt.key}
            onPress={() => setFilterType(opt.key)}
            style={[
              styles.chip,
              {
                backgroundColor:
                  filterType === opt.key ? theme.primary : theme.card,
                borderColor:
                  filterType === opt.key ? theme.primary : theme.border,
              },
            ]}
          >
            <Text
              style={[
                styles.chipText,
                {
                  color:
                    filterType === opt.key ? "#fff" : theme.textSecondary,
                },
              ]}
            >
              {opt.label}
            </Text>
          </TouchableOpacity>
        ))}
      </View>

      {/* Results count */}
      {filterType !== "all" && (
        <Text style={[styles.resultCount, { color: theme.textSecondary }]}>
          Showing {filteredAndSorted.length} of {history.length} results
        </Text>
      )}

      {/* Predictions List */}
      {loading ? (
        <Card style={styles.emptyCard}>
          <ActivityIndicator
            size="small"
            color={theme.primary}
            style={{ marginBottom: 12 }}
          />
          <Text style={[styles.emptyText, { color: theme.textSecondary }]}>
            Loading predictions...
          </Text>
        </Card>
      ) : filteredAndSorted.length === 0 ? (
        <Card style={styles.emptyCard}>
          <Text style={styles.emptyEmoji}>📊</Text>
          <Text style={[styles.emptyTitle, { color: theme.text }]}>
            {filterType !== "all"
              ? "No matching predictions"
              : "No predictions yet"}
          </Text>
          <Text style={[styles.emptyText, { color: theme.textSecondary }]}>
            {filterType !== "all"
              ? "Try a different filter"
              : `Run AI modules to see ${petName}'s results here`}
          </Text>
        </Card>
      ) : (
        filteredAndSorted.map((h, i) => (
          <Card key={h.id || i} style={styles.histCard}>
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
          </Card>
        ))
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { padding: 20, paddingTop: 60, paddingBottom: 40 },
  back: { fontSize: 15, fontWeight: "600", marginBottom: 12 },

  // Header
  headerRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
    marginBottom: 24,
  },
  headerEmoji: { fontSize: 42 },
  title: { fontSize: 22, fontWeight: "800", marginBottom: 2 },
  subtitle: { fontSize: 13 },

  // Controls
  controlLabel: {
    fontSize: 12,
    fontWeight: "600",
    textTransform: "uppercase",
    letterSpacing: 0.5,
    marginBottom: 8,
    marginTop: 4,
  },
  chipRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
    marginBottom: 16,
  },
  chip: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 20,
    borderWidth: 1.5,
  },
  chipText: { fontSize: 13, fontWeight: "600" },

  // Result count
  resultCount: { fontSize: 12, marginBottom: 12, fontStyle: "italic" },

  // Empty
  emptyCard: { alignItems: "center", padding: 24 },
  emptyEmoji: { fontSize: 40, marginBottom: 8 },
  emptyTitle: { fontSize: 15, fontWeight: "700", marginBottom: 4 },
  emptyText: { fontSize: 13, textAlign: "center" },

  // History cards
  histCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    marginBottom: 4,
  },
  histEmoji: { fontSize: 26 },
  histType: { fontSize: 13, fontWeight: "700" },
  histResult: { fontSize: 12, marginTop: 2 },
  histDate: { fontSize: 10, marginTop: 2, fontStyle: "italic" },
  confBadge: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: 20 },
  confText: { fontSize: 12, fontWeight: "700" },
});
