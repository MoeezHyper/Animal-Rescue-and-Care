import React, { memo, useState, useCallback, useMemo, useEffect, useRef } from "react";
import { View, Text, StyleSheet, Image, Platform, ScrollView } from "react-native";
import { RefreshFlatList } from "../ui/PawRefresh";
import { Ionicons } from "@expo/vector-icons";
import Animated, { FadeIn, useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";
import { useTheme } from "../context/ThemeContext";
import { aiApi, petApi } from "../api/index";
import {
  Badge,
  Button,
  Card,
  Chip,
  EmptyState,
  PetFace,
  ErrorState,
  Screen,
  ScreenHeader,
  SkeletonList,
  timingConfig,
  useScreenPadding,
} from "../ui";
import { getErrorMessage } from "../api/axiosClient";
import { parseResult, toPercent, parseServerDate } from "./ai/aiHelpers";
import { PendingSyncBadge, ScoreBar, confTone } from "./ai/aiUi";
import { useCachedQuery } from "../hooks/useCachedQuery";
import { qk, TTL } from "../utils/queryKeys";
import { usePendingPredictions } from "../services/scanSync";
import AttachToPetSheet from "../components/AttachToPetSheet";
import { aiSpecies, checkTitle, possessive } from "./ai/checks";

const fetchPets = () => petApi.getAll().then((r) => r?.data?.pets || []);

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

// Optional type filter: tap a chip again to show every type. The dot uses the
// same pastel as that type's result cards (see typeTone).
const TYPE_FILTERS = [
  { key: "emotion", label: "Mood check", tone: "lavender" },
  { key: "eye_disease", label: "Eye check", tone: "sky" },
  { key: "breed", label: "Breed check", tone: "butter" },
];

// Pastel per prediction family (AI = lavender, eye = sky, breed = butter).
const typeTone = (type = "") =>
  String(type).startsWith("eye_disease") ? "sky" : String(type).startsWith("breed") ? "butter" : "lavender";

const getTypeIcon = (type) =>
  ({
    emotion: "😺",
    eye_disease: "👁️",
    eye_disease_cat: "👁️",
    eye_disease_dog: "👁️",
    breed: "🐾",
  })[type] || "🤖";

// Cat/dog emotion and breed results show the drawn pet face; other types
// keep their emoji.
const PET_FACE_TYPES = { emotion_cat: "cat", emotion_dog: "dog", breed_cat: "cat", breed_dog: "dog" };
const TypeIcon = ({ type, style }) =>
  PET_FACE_TYPES[type] ? (
    <PetFace species={PET_FACE_TYPES[type]} size={28} />
  ) : (
    <Text style={style}>{getTypeIcon(type)}</Text>
  );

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

export default function AllPredictionsScreen({ navigation, route }) {
  const { theme, type, radius, space } = useTheme();
  const { petId, petSpecies } = route.params || {};
  // No petId: the Quick checks list (checks not saved to a pet).
  const quickMode = !petId;
  // Callers without petName (notifications) get the name from the cached pet list.
  const { data: pets } = useCachedQuery(qk.pets(), fetchPets, {
    ttl: TTL.pets,
    enabled: Boolean(petId && !route.params?.petName),
  });
  const cachedPet = petId && Array.isArray(pets) ? pets.find((p) => String(p.id) === String(petId)) : null;
  const petName = route.params?.petName || cachedPet?.name || "Your pet";
  const petFace = aiSpecies(petSpecies || cachedPet?.species);
  const [attachFor, setAttachFor] = useState(null);

  const [sortBy, setSortBy] = useState("newest");
  const [filterType, setFilterType] = useState("all");
  const [expandedId, setExpandedId] = useState(null);

  // Same cache entry as the pet's detail screen; scan screens invalidate it
  // after saving a prediction, so returning here shows the new result.
  const {
    data: rawHistory,
    error: loadError,
    loading,
    refreshing,
    refresh,
  } = useCachedQuery(
    qk.predictions(petId),
    () => aiApi.getHistory({ pet_id: petId }).then((res) => res?.data?.predictions || []),
    { ttl: TTL.predictions },
  );
  // Scans analysed on the phone whose background save hasn't finished yet:
  // listed first, marked "Waiting to sync", so nothing looks lost.
  const allPending = usePendingPredictions(petId);
  const pendingScans = useMemo(
    () => (quickMode ? allPending.filter((p) => !p.pet_id) : allPending),
    [allPending, quickMode],
  );
  const serverRows = useMemo(
    () => (quickMode ? (rawHistory || []).filter((p) => !p.pet_id) : rawHistory || []),
    [rawHistory, quickMode],
  );
  const history = useMemo(
    () => [
      ...pendingScans,
      ...serverRows.map((p) => ({
        ...p,
        result: parseResult(p.result),
        confidence: toNumber(p.confidence),
      })),
    ],
    [serverRows, pendingScans],
  );
  const error = loadError ? getErrorMessage(loadError, "Could not load your checks.") : null;

  // Scan photos only show when a card is expanded: warm the image cache for
  // the newest few so expanding them doesn't wait on the download.
  useEffect(() => {
    if (!serverRows.length) return;
    serverRows
      .filter((p) => p.input_url && !String(p.prediction_type || "").startsWith("emotion"))
      .slice(0, 6)
      .forEach((p) => { Image.prefetch(p.input_url).catch(() => {}); });
  }, [serverRows]);

  const onRefresh = refresh;
  const retryLoad = refresh;

  // Filter + sort
  const filteredAndSorted = useMemo(() => {
    let items = [...history];

    // Filter
    if (filterType !== "all") {
      items = items.filter((h) => h.prediction_type?.startsWith(filterType));
    }

    // Sort (scans still waiting to sync always stay on top)
    if (sortBy === "newest") {
      items.sort((a, b) => toTime(b.created_at) - toTime(a.created_at));
    } else if (sortBy === "oldest") {
      items.sort((a, b) => toTime(a.created_at) - toTime(b.created_at));
    } else if (sortBy === "confidence") {
      items.sort((a, b) => (b.confidence || 0) - (a.confidence || 0));
    }

    return [...items.filter((h) => h.pending), ...items.filter((h) => !h.pending)];
  }, [history, sortBy, filterType]);

  // Entrance animation only for the cards of the first populated list. A card
  // keeps its decision while it stays mounted (Card's tree differs with and
  // without an entrance), and cards that mount later - filter changes, retry -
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


  const pad = useScreenPadding();
  const toggleExpanded = useCallback((key) => setExpandedId((cur) => (cur === key ? null : key)), []);
  // "Add to a pet" on a quick check. Stable so the memoised cards don't re-render.
  const openAttach = useCallback(
    (h) => setAttachFor({ id: h.id, prediction_type: h.prediction_type, result: h.result }),
    [],
  );

  const renderItem = ({ item: h, index: i }) => {
    const key = h.id || String(i);
    return (
      <PredictionCard
        item={h}
        index={shouldAnimate(key) ? i : undefined}
        expanded={expandedId === key}
        itemKey={key}
        onToggle={toggleExpanded}
        quickMode={quickMode}
        onAttach={quickMode ? openAttach : undefined}
      />
    );
  };

  const header = (
    <View>
      {quickMode ? (
        <ScreenHeader
          title="Quick checks"
          icon="flash"
          tone="lavender"
          subtitle={`${history.length} not saved to a pet`}
        />
      ) : (
        <ScreenHeader
          title={`${possessive(petName)} health checks`}
          art={petFace ? <PetFace species={petFace} size={28} /> : undefined}
          emoji={petFace ? undefined : "🐾"}
          tone="lavender"
          subtitle={history.length === 1 ? "1 check" : `${history.length} checks`}
        />
      )}

      {/* Row 1: sort (one always selected). Row 2: optional type filter. */}
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        style={{ flexGrow: 0, marginHorizontal: -space.screen }}
        contentContainerStyle={[styles.chipRow, { paddingHorizontal: space.screen }]}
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
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        style={{ flexGrow: 0, marginHorizontal: -space.screen }}
        contentContainerStyle={[styles.chipRow, { paddingHorizontal: space.screen }]}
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

      {/* Results count */}
      {filterType !== "all" && (
        <Text style={[type.caption, styles.resultCount, { color: theme.textSecondary }]}>
          Showing {filteredAndSorted.length} of {history.length} checks
        </Text>
      )}

      {/* A failed refresh keeps the last list but says so. */}
      {!loading && error && history.length > 0 ? (
        <ErrorState compact message={error} onRetry={onRefresh} retrying={refreshing} />
      ) : null}

      {loading ? (
        <SkeletonList count={4} />
      ) : error && history.length === 0 ? (
        <ErrorState message={error} onRetry={retryLoad} />
      ) : null}
    </View>
  );

  const empty =
    !loading && !(error && history.length === 0) ? (
      <EmptyState
        mascot={filterType !== "all" ? "cat" : "paw"}
        compact
        title={filterType !== "all" ? "No matching checks" : quickMode ? "No quick checks" : "No checks yet"}
        message={
          filterType !== "all"
            ? "Try a different filter"
            : quickMode
              ? "Checks of strays or a friend's pet show up here."
              : `Run a Mood, Eye or Breed check for ${petName} to see it here.`
        }
      />
    ) : null;

  // Long histories: a virtualised list instead of mapping every card into a ScrollView.
  return (
    <View style={styles.flex1}>
      <Screen scroll={false} padded={false} edges={[]} pattern>
        <RefreshFlatList
          data={listShown ? filteredAndSorted : EMPTY_LIST}
          keyExtractor={predictionKey}
          renderItem={renderItem}
          extraData={expandedId}
          ListHeaderComponent={header}
          ListEmptyComponent={empty}
          contentContainerStyle={pad}
          showsVerticalScrollIndicator={false}
          initialNumToRender={8}
          maxToRenderPerBatch={8}
          windowSize={9}
          removeClippedSubviews={Platform.OS === "android"}
          refreshing={refreshing}
          onRefresh={onRefresh}
          refreshOffset={pad.paddingTop}
        />
      </Screen>
      <AttachToPetSheet
        visible={Boolean(attachFor)}
        prediction={attachFor}
        onClose={() => setAttachFor(null)}
      />
    </View>
  );
}

const EMPTY_LIST = [];
const predictionKey = (h, i) => h.id || String(i);

// One prediction; memoised so expanding a card re-renders only that card.
const PredictionCard = memo(function PredictionCard({
  item: h,
  index,
  expanded,
  itemKey,
  onToggle,
  quickMode,
  onAttach,
}) {
  const { theme, type, radius } = useTheme();
  const details = expanded ? getDetailLines(h.result) : [];
  const isImage = !String(h.prediction_type || "").startsWith("emotion");
  const tone = typeTone(h.prediction_type);
  const p = theme.pastel[tone];
  const conf = h.confidence;
  const confFraction = conf != null ? (toPercent(conf) ?? 0) / 100 : 0;
  // Quick checks name the species ("Cat eye check"): there is no pet to say it.
  const caption = quickMode
    ? checkTitle(h.prediction_type, { withSpecies: true, result: h.result })
    : checkTitle(h.prediction_type);
  return (
    <Card
      index={index}
      onPress={() => onToggle(itemKey)}
      accessibilityLabel={`${caption}: ${getResultSummary(h)}`}
      accessibilityHint={expanded ? "Collapse details" : "Show details"}
    >
      <View style={styles.histMain}>
        <View style={[styles.typeBubble, { backgroundColor: p.bg, borderRadius: radius.md }]}>
          <TypeIcon type={h.prediction_type} style={styles.typeEmoji} />
        </View>
        <View style={styles.flex1}>
          <Text style={[type.caption, { color: p.fg }]}>{caption}</Text>
          <Text style={[type.title, { color: theme.text }]} numberOfLines={1}>
            {getResultSummary(h)}
          </Text>
          <Text style={[type.caption, { color: theme.textMuted }]}>{formatDate(h.created_at)}</Text>
        </View>
        {conf != null && (
          <Badge inRow label={`${conf.toFixed(0)}%`} tone={conf >= 80 ? "mint" : "butter"} />
        )}
        <Chevron open={expanded} color={theme.textMuted} />
      </View>
      {h.pending ? <PendingSyncBadge state={h.syncState} style={styles.pendingBadge} /> : null}
      {onAttach ? (
        h.pending ? (
          <Text style={[type.caption, styles.attachRow, { color: theme.textSecondary }]}>
            Syncing, you can add it to a pet once it's saved
          </Text>
        ) : h.id ? (
          <Button
            title="Add to a pet"
            icon="add-circle-outline"
            size="sm"
            variant="soft"
            onPress={() => onAttach(h)}
            accessibilityLabel={`Add this ${caption.toLowerCase()} to a pet`}
            style={styles.attachRow}
          />
        ) : null
      ) : null}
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
});

// Chevron that turns between "down" and "up" (smooth, no overshoot).
function Chevron({ open, color }) {
  const rot = useSharedValue(open ? 1 : 0);
  useEffect(() => {
    rot.value = withTiming(open ? 1 : 0, timingConfig(200));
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
  chipRow: { gap: 8, paddingBottom: 10 },
  resultCount: { marginBottom: 6 },
  histMain: { flexDirection: "row", alignItems: "center", gap: 12 },
  typeBubble: { width: 46, height: 46, alignItems: "center", justifyContent: "center" },
  typeEmoji: { fontSize: 22 },
  pendingBadge: { marginTop: 8 },
  attachRow: { marginTop: 10, alignSelf: "flex-start" },
  detailBox: { borderTopWidth: StyleSheet.hairlineWidth, marginTop: 12, paddingTop: 12, gap: 8 },
  detailImage: { width: "100%", height: 170, marginBottom: 4 },
  detailRow: { flexDirection: "row", gap: 8 },
  detailDot: { width: 6, height: 6, borderRadius: 3, marginTop: 7 },
});
