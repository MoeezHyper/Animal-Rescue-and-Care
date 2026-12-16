import React, { useState, useEffect, useMemo, useRef } from "react";
import { View, Text, StyleSheet } from "react-native";
import { Ionicons, MaterialCommunityIcons } from "@expo/vector-icons";
import Animated from "react-native-reanimated";
import { useTheme } from "../context/ThemeContext";
import { aiApi, petApi } from "../api/index";
import {
  AnimatedListItem,
  Badge,
  BackButton,
  Card,
  Divider,
  EmptyState,
  ErrorState,
  FadeInView,
  fadeIn,
  FullScreenLoader,
  PawPattern,
  PetHeroAvatar,
  Screen,
  SectionTitle,
  SkeletonList,
  StatCard,
} from "../ui";
import { getCachedAIPet, peekCachedAIPet, setCachedAIPet } from "../utils/petHealthCache";
import { parseResult, parseServerDate } from "./ai/aiHelpers";
import { getErrorMessage } from "../api/axiosClient";
import { scanSync, usePendingPredictions } from "../services/scanSync";
import { PendingSyncBadge } from "./ai/aiUi";

// Health status → Badge look (labels unchanged).
const HEALTH_LOOK = {
  Critical: { tone: "rose", icon: "medkit" },
  "Needs Attention": { tone: "butter", icon: "alert-circle" },
  Healthy: { tone: "mint", icon: "heart" },
};

// Pastel per prediction family (AI = lavender, eye = sky, breed = butter).
const typeTone = (type = "") =>
  String(type).startsWith("eye_disease") ? "sky" : String(type).startsWith("breed") ? "butter" : "lavender";

// One tappable module row: pastel icon bubble, title, description, chevron.
function ModuleCard({ icon, iconFamily, tone, title, desc, onPress, index }) {
  const { theme, type, radius } = useTheme();
  const p = theme.pastel[tone] || theme.pastel.mint;
  const Icon = iconFamily === "mci" ? MaterialCommunityIcons : Ionicons;
  return (
    <Card onPress={onPress} index={index} accessibilityLabel={title} accessibilityHint={desc} style={styles.moduleCard}>
      <View style={[styles.moduleIcon, { backgroundColor: p.bg, borderRadius: radius.md }]}>
        <Icon name={icon} size={22} color={p.fg} />
      </View>
      <View style={styles.flex1}>
        <Text style={[type.title, { color: theme.text }]}>{title}</Text>
        <Text style={[type.small, { color: theme.textSecondary, marginTop: 1 }]}>{desc}</Text>
      </View>
      <Ionicons name="chevron-forward" size={18} color={theme.textMuted} />
    </Card>
  );
}

const toNumber = (v) => {
  const n = Number(v);
  return v == null || v === "" || !Number.isFinite(n) ? null : n;
};


export default function PetDetailScreen({ navigation, route }) {
  const { theme, type, radius } = useTheme();
  const params = route.params || {};
  const { petId } = params;
  // Route params are a snapshot; the live pet record (fetched below) wins so
  // edits made elsewhere (name, species, photo, breed) show up here.
  const [pet, setPet] = useState(null);
  const petName = pet?.name || params.petName || "Your pet";
  const petSpecies = pet?.species || params.petSpecies || "";
  const petBreed = pet?.breed ?? params.petBreed;
  const petAvatar = pet?.avatar_url || params.petAvatar || null;
  const speciesKey = String(petSpecies).toLowerCase();
  const isDog = speciesKey === "dog";
  const isCat = speciesKey === "cat";
  const speciesLabel = isDog ? "Dog" : isCat ? "Cat" : petSpecies || "Pet";
  const petEmoji = isDog ? "🐶" : isCat ? "🐱" : "🐾";

  // Decided synchronously on the first render: history already fresh in memory
  // shows at once; anything else (AsyncStorage copy or a network fetch) starts
  // on the loader, so the content never flashes before a cache miss is known.
  const [initialHistory] = useState(() => peekCachedAIPet(petId));
  const [serverHistory, setHistory] = useState(() => initialHistory || []);
  // Scans of this pet analysed on the phone whose background save hasn't
  // finished: shown first ("Waiting to sync"), then replaced by the saved row.
  const pendingScans = usePendingPredictions(petId);
  const history = useMemo(() => [...pendingScans, ...serverHistory], [pendingScans, serverHistory]);
  const [refreshing, setRefreshing] = useState(false);
  const [loadingHistory, setLoadingHistory] = useState(initialHistory === null);
  const [isCacheMiss, setIsCacheMiss] = useState(initialHistory === null);
  const [historyError, setHistoryError] = useState(null);
  // petBreed can be updated live after a breed scan — start from route params
  const [livePetBreed, setLivePetBreed] = useState(petBreed || null);
  const mountedRef = useRef(true);
  const hasLoadedRef = useRef(initialHistory !== null);

  // Use a ref so the listener always calls the latest version of loadHistory
  // without needing to re-register on every render.
  const loadHistoryRef = useRef(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Register a 'focus' listener — fires every time this screen becomes active,
  // including when the user presses Back from any scan screen in the same stack.
  // Scan screens invalidate the per-pet cache after a successful prediction,
  // so a cache-first load here is always fresh.
  useEffect(() => {
    const unsubscribe = navigation.addListener('focus', () => {
      if (loadHistoryRef.current) {
        loadHistoryRef.current();
      }
      petApi
        .getOne(petId)
        .then((res) => {
          if (!mountedRef.current || !res.data?.pet) return;
          setPet(res.data.pet);
          if (res.data.pet.breed) setLivePetBreed(res.data.pet.breed);
        })
        .catch(() => {});
    });
    return unsubscribe;
  }, [navigation, petId]);

  // A background save for this pet finished: reload the history (the cache
  // was invalidated) and the pet (a breed scan updates its breed).
  useEffect(() => scanSync.subscribe((event) => {
    if (event.type !== "saved" || event.entry?.kind !== "ai" || event.entry?.fields?.pet_id !== String(petId)) return;
    if (loadHistoryRef.current) loadHistoryRef.current();
    petApi
      .getOne(petId)
      .then((res) => {
        if (!mountedRef.current || !res.data?.pet) return;
        setPet(res.data.pet);
        if (res.data.pet.breed) setLivePetBreed(res.data.pet.breed);
      })
      .catch(() => {});
  }), [petId]);

  const loadHistory = async ({ forceRefresh = false } = {}) => {
    // ── 1. Try per-pet cache first (only when NOT force-refreshing) ────
    if (!forceRefresh) {
      const cached = await getCachedAIPet(petId);
      if (cached !== null) {
        if (!mountedRef.current) return;
        setHistory(cached);
        hasLoadedRef.current = true;
        setLoadingHistory(false);
        setIsCacheMiss(false);
        setHistoryError(null);
        return;
      }
    }

    // ── 2. Fetch from backend. Only blank the screen on the very first load;
    //       later refreshes keep showing the current list.
    if (!mountedRef.current) return;
    if (!hasLoadedRef.current) {
      setIsCacheMiss(true);
      setLoadingHistory(true);
    }
    try {
      const res = await aiApi.getHistory({ pet_id: petId });
      const fresh = res?.data?.predictions || [];
      if (!mountedRef.current) return;
      setHistory(fresh);
      setCachedAIPet(petId, fresh);
      hasLoadedRef.current = true;
      setHistoryError(null);

      // Auto-update breed from latest breed prediction so it appears immediately
      const latestBreed = fresh.find(p => p.prediction_type?.startsWith('breed'));
      const breedResult = parseResult(latestBreed?.result);
      if (breedResult?.breed) {
        setLivePetBreed(breedResult.breed);
      }
    } catch (e) {
      // Don't fall through to a misleading "No predictions yet".
      if (mountedRef.current) setHistoryError(getErrorMessage(e, "Couldn't load predictions."));
    }
    if (mountedRef.current) {
      setLoadingHistory(false);
      setIsCacheMiss(false);
    }
  };

  // Keep the ref in sync with the latest closure on every render.
  loadHistoryRef.current = loadHistory;


  const onRefresh = async () => {
    if (refreshing) return;
    setRefreshing(true);
    try {
      await loadHistory({ forceRefresh: true });
    } finally {
      if (mountedRef.current) setRefreshing(false);
    }
  };


  // The AI models only support cats and dogs.
  const AI_MODULES = !(isCat || isDog) ? [] : [
    {
      icon: "mic-outline",
      label: `${speciesLabel} Emotion Detection`,
      screen: isCat ? "EmotionDetectionCat" : "EmotionDetectionDog",
      desc: `Analyze ${petName}'s sounds to detect emotions`,
    },
    {
      icon: "eye-outline",
      label: `${speciesLabel} Eye Disease Scan`,
      screen: isCat ? "EyeDiseaseCat" : "EyeDiseaseDog",
      desc: `Detect eye conditions from ${petName}'s photos`,
    },
    {
      icon: "dna",
      iconFamily: "mci",
      label: `${speciesLabel} Breed Identification`,
      screen: isCat ? "BreedDetectionCat" : "BreedDetectionDog",
      desc: `Identify ${petName}'s breed`,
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
    const r = parseResult(prediction.result);
    if (!r) return "See result";
    return r.emotion || r.disease || r.breed || "See result";
  };

  // Compute health status from latest AI predictions
  const getHealthStatus = () => {
    // Check last eye disease scan
    const lastEyeScan = history.find((h) =>
      h.prediction_type?.startsWith("eye_disease")
    );
    const eyeResult = parseResult(lastEyeScan?.result);
    if (eyeResult?.disease) {
      const disease = String(eyeResult.disease).toLowerCase();
      if (disease !== "healthy") {
        return { label: "Critical" };
      }
    }

    // Check last emotion scan
    const lastEmotionScan = history.find((h) =>
      h.prediction_type?.startsWith("emotion")
    );
    const emotionResult = parseResult(lastEmotionScan?.result);
    if (emotionResult?.emotion) {
      const emotion = String(emotionResult.emotion).toLowerCase();
      if (emotion === "angry" || emotion === "distressed") {
        return { label: "Needs Attention" };
      }
    }

    return { label: "Healthy" };
  };

  const healthStatus = getHealthStatus();

  const formatDate = (dateStr) => {
    // Server timestamps are UTC; parseServerDate makes sure zone-less ones are
    // read as UTC, then everything below is shown in local time.
    const d = parseServerDate(dateStr);
    if (!d) return "";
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
    return <FullScreenLoader message="Loading pet details..." />;
  }

  const heroTone = isDog ? "butter" : isCat ? "sky" : "mint";
  const hero = theme.pastel[heroTone];
  // Species badge must contrast with the hero card (never the hero's own tone).
  const speciesTone = isDog ? "peach" : isCat ? "lavender" : "sky";
  const healthLook = HEALTH_LOOK[healthStatus.label] || HEALTH_LOOK.Healthy;
  const highConfidence = history.filter((h) => (toNumber(h.confidence) || 0) >= 80).length;

  return (
    <Screen refreshing={refreshing} onRefresh={onRefresh}>
      <BackButton onPress={() => navigation.goBack()} style={styles.back} />

      {/* Pet hero */}
      <FadeInView from="down">
        <View
          style={[
            styles.hero,
            { backgroundColor: hero.bg, borderColor: hero.border, borderRadius: radius.xl },
          ]}
        >
          <PawPattern color={hero.fg} opacity={0.08} />
          <PetHeroAvatar
            uri={petAvatar}
            name={petName}
            emoji={petAvatar ? undefined : petEmoji}
            species={speciesKey}
            size={88}
            tone={heroTone}
            ring
          />
          <Text style={[type.h1, styles.center, { color: theme.text, marginTop: 12 }]} accessibilityRole="header">
            {petName}{' '}
          </Text>
          {/* Badges fade in together, just after the avatar. */}
          <Animated.View entering={fadeIn(160)} style={styles.badgeRow}>
            <Badge label={healthStatus.label} tone={healthLook.tone} icon={healthLook.icon} />
            <Badge label={speciesLabel} tone={speciesTone} />
            {livePetBreed ? (
              <Badge label={livePetBreed} tone="mint" icon="ribbon-outline" />
            ) : null}
          </Animated.View>
        </View>
      </FadeInView>

      {/* Stats */}
      <View style={styles.statsRow}>
        <StatCard value={history.length} label="Total Scans" icon="scan-outline" tone="lavender" countUp index={1} />
        <StatCard value={highConfidence} label="High Confidence" icon="checkmark-done" tone="mint" countUp index={2} />
      </View>

      {/* AI Health Modules */}
      <SectionTitle title="AI Health Modules" icon="sparkles" subtitle={`Quick checks for ${petName}`} />
      {AI_MODULES.length === 0 && (
        <Card tint="butter" elevated={false} style={styles.infoCard}>
          <Ionicons name="information-circle-outline" size={20} color={theme.pastel.butter.fg} />
          <Text style={[type.small, styles.flex1, { color: theme.text }]}>
            AI health checks currently support cats and dogs only.
          </Text>
        </Card>
      )}
      {AI_MODULES.map((mod, i) => (
        <ModuleCard
          key={mod.screen}
          icon={mod.icon}
          iconFamily={mod.iconFamily}
          tone="lavender"
          title={mod.label}
          desc={mod.desc}
          index={3 + i}
          onPress={() =>
            navigation.navigate(mod.screen, {
              petId,
              petName,
              petSpecies,
            })
          }
        />
      ))}

      <SectionTitle title="Care & Records" icon="folder-open-outline" />
      {/* Medical records / OCR history (Module 7) */}
      <ModuleCard
        icon="document-text-outline"
        tone="sky"
        title="Medical Records"
        desc="Scanned vet reports, prescriptions & lab results"
        onPress={() => navigation.navigate("MedicalRecords", { petId, petName, initialTab: "history" })}
      />
      {/* Vet consultations (Module 9) */}
      <ModuleCard
        icon="library-outline"
        tone="sky"
        title="Consultation History"
        desc="Diagnoses & prescriptions from past vet visits"
        onPress={() => navigation.navigate("ConsultationHistory", { petId, petName })}
      />
      {/* Vaccinations (Module 10) */}
      <ModuleCard
        icon="needle"
        iconFamily="mci"
        tone="butter"
        title="Vaccinations"
        desc="Schedule, due dates & full vaccination history"
        onPress={() => navigation.navigate("Vaccination", { petId, petName })}
      />

      {/* Recent AI Predictions */}
      <SectionTitle title="Recent AI Predictions" icon="time-outline" />
      {loadingHistory ? (
        <SkeletonList count={2} />
      ) : historyError && history.length === 0 ? (
        <ErrorState
          message={historyError}
          onRetry={() => loadHistory({ forceRefresh: true })}
        />
      ) : history.length === 0 ? (
        <EmptyState
          mascot="paw"
          compact
          title="No predictions yet"
          message={`Use an AI module above to analyze ${petName}'s health`}
        />
      ) : (
        <Card padding={6}>
          {history.slice(0, 3).map((h, i) => {
            const conf = toNumber(h.confidence);
            const p = theme.pastel[typeTone(h.prediction_type)];
            return (
              <AnimatedListItem key={h.id || i} index={i}>
                {i > 0 ? <Divider inset /> : null}
                <View style={styles.histRow}>
                  <View style={[styles.histBubble, { backgroundColor: p.bg, borderRadius: radius.md }]}>
                    <Text style={styles.histEmoji}>{getTypeIcon(h.prediction_type)}</Text>
                  </View>
                  <View style={styles.flex1}>
                    <Text style={[type.caption, { color: p.fg }]}>{getTypeLabel(h.prediction_type)}</Text>
                    <Text style={[type.bodyStrong, { color: theme.text }]} numberOfLines={1}>
                      {getResultSummary(h)}
                    </Text>
                    <Text style={[type.caption, { color: theme.textMuted }]}>{formatDate(h.created_at)}</Text>
                    {h.pending ? <PendingSyncBadge state={h.syncState} style={styles.pendingBadge} /> : null}
                  </View>
                  {conf != null && (
                    <Badge label={`${conf.toFixed(0)}%`} tone={conf >= 80 ? "mint" : "butter"} />
                  )}
                </View>
              </AnimatedListItem>
            );
          })}
          {history.length >= 1 && (
            <Card
              elevated={false}
              onPress={() =>
                navigation.navigate("AllPredictions", {
                  petId,
                  petName,
                  petSpecies,
                })
              }
              accessibilityLabel="View Details"
              style={[styles.viewAll, { backgroundColor: theme.primaryLight, borderColor: theme.primaryLight }]}
            >
              <Text style={[type.button, { color: theme.primary }]}>View Details{' '}</Text>
              <Ionicons name="arrow-forward" size={16} color={theme.primary} />
            </Card>
          )}
        </Card>
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  flex1: { flex: 1 },
  center: { textAlign: "center" },
  back: { marginBottom: 14 },

  hero: {
    alignItems: "center",
    paddingVertical: 24,
    paddingHorizontal: 16,
    borderWidth: 1,
    overflow: "hidden",
  },
  badgeRow: { flexDirection: "row", flexWrap: "wrap", justifyContent: "center", gap: 8, marginTop: 10 },

  statsRow: { flexDirection: "row", gap: 12, marginTop: 14 },

  moduleCard: { flexDirection: "row", alignItems: "center", gap: 14 },
  moduleIcon: { width: 46, height: 46, alignItems: "center", justifyContent: "center" },
  infoCard: { flexDirection: "row", alignItems: "center", gap: 10 },

  histRow: { flexDirection: "row", alignItems: "center", gap: 12, padding: 10 },
  histBubble: { width: 42, height: 42, alignItems: "center", justifyContent: "center" },
  histEmoji: { fontSize: 20 },
  pendingBadge: { marginTop: 4 },
  viewAll: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingVertical: 12,
    margin: 6,
    marginTop: 8,
  },
});
