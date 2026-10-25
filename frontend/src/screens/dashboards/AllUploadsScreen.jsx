import React, { useState, useMemo } from "react";
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  TouchableOpacity,
  Dimensions,
} from "react-native";
import { useTheme } from "../../context/ThemeContext";
import { Card } from "../../components/Card";

const { width: SCREEN_WIDTH } = Dimensions.get("window");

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

const getTypeLabel = (type) => TYPE_LABELS[type] || type?.replace(/_/g, " ") || "Unknown";

const getTypeEmoji = (type) => {
  const t = type?.toLowerCase() || "";
  if (t.includes("emotion")) return "😺";
  if (t.includes("eye")) return "👁️";
  if (t.includes("breed")) return "🐾";
  return "🤖";
};

export default function AllUploadsScreen({ navigation, route }) {
  const { theme } = useTheme();
  const { uploads: rawUploads } = route.params || {};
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
      items.sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
    } else if (sortBy === "oldest") {
      items.sort((a, b) => new Date(a.created_at) - new Date(b.created_at));
    } else if (sortBy === "confidence") {
      items.sort((a, b) => (b.confidence || 0) - (a.confidence || 0));
    }

    return items;
  }, [uploads, sortBy, filterType]);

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

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: theme.background }}
      contentContainerStyle={styles.container}
      showsVerticalScrollIndicator={false}
    >
      {/* Header */}
      <View style={styles.header}>
        <TouchableOpacity
          onPress={() => navigation.goBack()}
          hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
        >
          <Text style={[styles.backBtn, { color: theme.primary }]}>← Back</Text>
        </TouchableOpacity>
        <Text style={[styles.title, { color: theme.text }]}>All Uploads</Text>
        <Text style={[styles.subtitle, { color: theme.textSecondary }]}>
          Complete repository of AI predictions ({uploads.length} total)
        </Text>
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
                  color: filterType === opt.key ? "#fff" : theme.textSecondary,
                },
              ]}
            >
              {opt.label}
            </Text>
          </TouchableOpacity>
        ))}
      </View>

      {/* Results Count Info */}
      <Text style={[styles.resultCount, { color: theme.textSecondary }]}>
        Showing {filteredAndSorted.length} of {uploads.length} uploads
      </Text>

      {/* Uploads List */}
      {filteredAndSorted.length === 0 ? (
        <Card style={styles.emptyCard}>
          <Text style={styles.emptyEmoji}>📁</Text>
          <Text style={[styles.emptyTitle, { color: theme.text }]}>
            No uploads match your filter
          </Text>
          <Text style={[styles.emptySubtitle, { color: theme.textSecondary }]}>
            Try changing your filter settings to view more uploads.
          </Text>
        </Card>
      ) : (
        filteredAndSorted.map((u, index) => (
          <Card key={u.id || index} style={styles.uploadCard}>
            <View style={styles.uploadTop}>
              <View style={styles.typeBadgeRow}>
                <Text style={styles.emojiIcon}>{getTypeEmoji(u.prediction_type)}</Text>
                <View
                  style={[
                    styles.uploadTypeBadge,
                    { backgroundColor: theme.primaryLight || "#6366f118" },
                  ]}
                >
                  <Text style={[styles.uploadTypeText, { color: theme.primary }]}>
                    {getTypeLabel(u.prediction_type)}
                  </Text>
                </View>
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
              {u.result_summary || "N/A"}
            </Text>
            <Text style={[styles.uploadDate, { color: theme.textSecondary }]}>
              {formatDate(u.created_at)}
            </Text>
          </Card>
        ))
      )}

      <View style={{ height: 40 }} />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { padding: 20, paddingTop: 56, paddingBottom: 40 },
  header: { marginBottom: 20 },
  backBtn: { fontSize: 15, fontWeight: "700", marginBottom: 12 },
  title: { fontSize: 26, fontWeight: "900", letterSpacing: -0.5 },
  subtitle: { fontSize: 13, marginTop: 4 },

  /* Controls */
  controlLabel: {
    fontSize: 11,
    fontWeight: "800",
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
  resultCount: { fontSize: 12, marginBottom: 16, fontStyle: "italic" },

  /* Empty state */
  emptyCard: { alignItems: "center", padding: 28, marginVertical: 20 },
  emptyEmoji: { fontSize: 44, marginBottom: 10 },
  emptyTitle: { fontSize: 16, fontWeight: "700", marginBottom: 4 },
  emptySubtitle: { fontSize: 13, textAlign: "center" },

  /* Card Styles */
  uploadCard: { marginBottom: 12, padding: 16 },
  uploadTop: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: 8,
  },
  typeBadgeRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  emojiIcon: { fontSize: 20 },
  uploadTypeBadge: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 8,
  },
  uploadTypeText: { fontSize: 11, fontWeight: "700" },
  uploadConfidence: { fontSize: 15, fontWeight: "800" },
  uploadResult: { fontSize: 16, fontWeight: "700", marginBottom: 4 },
  uploadDate: { fontSize: 11, fontStyle: "italic" },
});
