import React, { useState, useMemo } from "react";
import { View, Text, StyleSheet, FlatList } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useTheme } from "../../context/ThemeContext";
import { parseServerDate } from "../ai/aiHelpers";
import {
  Screen,
  ScreenHeader,
  Card,
  Badge,
  Chip,
  SegmentedTabs,
  ProgressBar,
  EmptyState,
  AnimatedListItem,
  useScreenPadding,
} from "../../ui";

// Server timestamps are UTC (zone-less ones included); compare as epoch ms.
const toTime = (value) => parseServerDate(value)?.getTime() || 0;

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
  const { theme, type, radius } = useTheme();
  const pad = useScreenPadding();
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
      items.sort((a, b) => toTime(b.created_at) - toTime(a.created_at));
    } else if (sortBy === "oldest") {
      items.sort((a, b) => toTime(a.created_at) - toTime(b.created_at));
    } else if (sortBy === "confidence") {
      items.sort((a, b) => (b.confidence || 0) - (a.confidence || 0));
    }

    return items;
  }, [uploads, sortBy, filterType]);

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
              <Badge label={getTypeLabel(u.prediction_type)} tone={visual.tone} size="sm" />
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
      <FlatList
        style={styles.flex}
        contentContainerStyle={pad}
        showsVerticalScrollIndicator={false}
        data={filteredAndSorted}
        keyExtractor={(u, index) => String(u.id ?? index)}
        renderItem={renderItem}
        initialNumToRender={10}
        windowSize={7}
        ListHeaderComponent={
          <>
            <ScreenHeader
              title="All Uploads"
              emoji="🗂️"
              tone="lavender"
              subtitle={`Complete repository of AI predictions (${uploads.length} total)`}
            />

            {/* Sort Controls */}
            <Text style={[type.overline, styles.controlLabel, { color: theme.textSecondary }]}>Sort by</Text>
            <SegmentedTabs options={SORT_OPTIONS} value={sortBy} onChange={setSortBy} />

            {/* Filter Controls */}
            <Text style={[type.overline, styles.controlLabel, { color: theme.textSecondary }]}>Filter by type</Text>
            <View style={styles.chipRow}>
              {TYPE_FILTERS.map((opt) => (
                <Chip
                  key={opt.key}
                  label={opt.label}
                  selected={filterType === opt.key}
                  onPress={() => setFilterType(opt.key)}
                  size="sm"
                />
              ))}
            </View>

            {/* Results Count Info */}
            <Text style={[type.caption, styles.resultCount, { color: theme.textSecondary }]}>
              Showing {filteredAndSorted.length} of {uploads.length} uploads
            </Text>
          </>
        }
        ListEmptyComponent={
          <EmptyState
            mascot="cat"
            title="No uploads match your filter"
            message="Try changing your filter settings to view more uploads."
          />
        }
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  controlLabel: { marginTop: 8, marginBottom: 2 },
  chipRow: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 8, marginBottom: 12 },
  resultCount: { marginBottom: 6 },
  uploadTop: { flexDirection: "row", alignItems: "flex-start", gap: 12 },
  typeIcon: { width: 42, height: 42, alignItems: "center", justifyContent: "center" },
  result: { marginTop: 6 },
  bar: { marginTop: 12 },
  dateRow: { flexDirection: "row", alignItems: "center", gap: 4, marginTop: 8 },
});
