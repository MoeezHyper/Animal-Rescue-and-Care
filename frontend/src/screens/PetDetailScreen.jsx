import React, { useState, useEffect, useMemo, useRef, useCallback } from "react";
import { InteractionManager, Pressable, View, Text, StyleSheet } from "react-native";
import { useFocusEffect } from "@react-navigation/native";
import { Ionicons, MaterialCommunityIcons } from "@expo/vector-icons";
import Animated from "react-native-reanimated";
import { useTheme } from "../context/ThemeContext";
import { useAuth } from "../context/AuthContext";
import { adoptionApi, aiApi, petApi, vaccinationApi } from "../api/index";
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
  IconButton,
  PawPattern,
  PetFace,
  PetHeroAvatar,
  Screen,
  SectionTitle,
  SkeletonList,
  StatCard,
} from "../ui";
import { getCachedAIPet, invalidatePetsCache, peekCachedAIPet, setCachedAIPet } from "../utils/petHealthCache";
import { parseResult, parseServerDate } from "./ai/aiHelpers";
import { getErrorMessage } from "../api/axiosClient";
import { scanSync, usePendingPredictions } from "../services/scanSync";
import { PendingSyncBadge } from "./ai/aiUi";
import { CHECKS, CHECK_ORDER, checkTitle, openScan, possessive } from "./ai/checks";
import PetEditSheet from "../components/PetEditSheet";
import { formatWeight } from "../components/PetFormParts";
import { findOpenListingForPet } from "../utils/adoption";
import { petCheckStatus, petVaccineStatus, statusBadgeProps, vaccineSummary } from "../utils/petStatus";
import { useCachedQuery } from "../hooks/useCachedQuery";
import { qk, TTL } from "../utils/queryKeys";
import { syncVaccineReminders } from "../utils/vaccineReminders";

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

// The fields this screen shows. The server doesn't bump updated_at on edits,
// so compare them too: an unchanged pet keeps the same object (no re-render).
const PET_FIELDS = ["id", "updated_at", "name", "species", "breed", "age_years", "weight_kg", "avatar_url"];

// Roles that can post a pet for adoption.
const ADOPTION_POSTER_ROLES = ["user", "ngo", "admin"];
const samePet = (a, b) => !!a && !!b && PET_FIELDS.every((k) => String(a[k] ?? "") === String(b[k] ?? ""));


export default function PetDetailScreen({ navigation, route }) {
  const { theme, type, radius } = useTheme();
  const { user, role } = useAuth();
  const userId = user?.id;
  const params = route.params || {};
  const { petId } = params;
  const [editing, setEditing] = useState(false);
  // Route params are a snapshot; the live pet record (fetched below) wins so
  // edits made elsewhere (name, species, photo, breed) show up here.
  const [pet, setPet] = useState(null);
  // The pet was removed (e.g. on another device): show a way back to the list.
  const [gone, setGone] = useState(false);
  const petName = pet?.name || params.petName || "Your pet";
  const petSpecies = pet?.species || params.petSpecies || "";
  const petBreed = pet?.breed ?? params.petBreed;
  const petAvatar = pet?.avatar_url || params.petAvatar || null;
  const speciesKey = String(petSpecies).toLowerCase();
  const isDog = speciesKey === "dog";
  const isCat = speciesKey === "cat";
  const speciesLabel = isDog ? "Dog" : isCat ? "Cat" : petSpecies || "Pet";
  // Avatar fallback without a photo: the drawn cat/dog face, sized like
  // Avatar's own species face (68% of the 88 pt hero avatar).
  const petEmoji = isDog || isCat ? <PetFace species={speciesKey} size={60} /> : "🐾";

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
  // petBreed can be updated live after a breed scan - start from route params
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

  // Vaccine badge and the Vaccinations row: the same cached list (and
  // fetcher) Home and Pet health use.
  const vaccQ = useCachedQuery(
    qk.vaccinationsUpcoming(),
    async () => {
      const res = await vaccinationApi.getUpcoming();
      const due = res?.data?.vaccinations || [];
      syncVaccineReminders(due, userId);
      return due;
    },
    { ttl: TTL.vaccinations },
  );
  const upcomingVaccines = vaccQ.hasData ? vaccQ.data : null;

  // "Find a new home" row: only for the owner of the live pet record. The
  // owner's listings (same cache and fetcher as Adoption) tell whether this
  // pet is already listed.
  const showHomeRow =
    !!pet && !!userId && pet.owner_id === userId && ADOPTION_POSTER_ROLES.includes(role);
  const listingsQ = useCachedQuery(
    showHomeRow ? qk.myAdoptionListings() : null,
    () => adoptionApi.getMyListings().then((res) => res.data.listings || []),
    { ttl: TTL.adoptions },
  );
  const openListing = showHomeRow ? findOpenListingForPet(listingsQ.data, pet) : null;

  // Live pet record. An unchanged pet keeps the current object, so coming
  // back to this screen doesn't re-render it for nothing.
  const applyPet = useCallback((next) => {
    if (!next) return;
    setPet((cur) => (samePet(cur, next) ? cur : next));
    if (next.breed) setLivePetBreed(next.breed);
  }, []);
  const fetchPet = useCallback(() => {
    petApi
      .getOne(petId)
      .then((res) => {
        if (mountedRef.current) applyPet(res.data?.pet);
      })
      .catch((err) => {
        if (!mountedRef.current || (err?.status ?? err?.response?.status) !== 404) return;
        setGone(true);
        invalidatePetsCache().catch(() => {});
      });
  }, [petId, applyPet]);

  // Every time this screen becomes active (also Back from a scan screen):
  // reload after the transition has finished, so the screen doesn't re-render
  // mid-animation. Scan screens invalidate the per-pet cache after a saved
  // check, so a cache-first load here is always fresh.
  useFocusEffect(
    useCallback(() => {
      const task = InteractionManager.runAfterInteractions(() => {
        if (loadHistoryRef.current) loadHistoryRef.current();
        fetchPet();
      });
      return () => task.cancel();
    }, [fetchPet])
  );

  // A background save for this pet finished: reload the history (the cache
  // was invalidated) and the pet (a breed scan updates its breed).
  useEffect(() => scanSync.subscribe((event) => {
    if (event.type !== "saved" || event.entry?.kind !== "ai" || event.entry?.fields?.pet_id !== String(petId)) return;
    if (loadHistoryRef.current) loadHistoryRef.current();
    fetchPet();
  }), [petId, fetchPet]);

  // Opened with { edit: true } (e.g. "Add Bella's age" on Vaccinations): open
  // the edit sheet once the pet has loaded, then drop the param so Back and
  // refocus don't open it again.
  const wantsEdit = params.edit === true;
  useEffect(() => {
    if (!wantsEdit || !pet) return;
    setEditing(true);
    navigation.setParams({ edit: undefined });
  }, [wantsEdit, pet, navigation]);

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
      if (mountedRef.current) setHistoryError(getErrorMessage(e, "Couldn't load the health checks."));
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
      fetchPet();
      await Promise.all([loadHistory({ forceRefresh: true }), vaccQ.refetch()]);
    } finally {
      if (mountedRef.current) setRefreshing(false);
    }
  };


  // The AI models only support cats and dogs. Each check opens the scan
  // screen for this pet, so the result goes to this pet's health history.
  const MODULE_DESC = {
    mood: `Hear how ${petName} is feeling from a short sound`,
    eye: "Look for eye problems in a close-up photo",
    breed: `Find ${possessive(petName)} likely breed from a photo`,
  };
  const AI_MODULES = !(isCat || isDog) ? [] : CHECK_ORDER.map((k) => ({
    key: k,
    icon: CHECKS[k].icon,
    iconFamily: CHECKS[k].iconFamily,
    tone: CHECKS[k].tone,
    label: CHECKS[k].name,
    desc: MODULE_DESC[k],
  }));

  const getTypeIcon = (type) =>
    ({
      emotion: "😺",
      emotion_cat: <PetFace species="cat" size={26} />,
      emotion_dog: <PetFace species="dog" size={26} />,
      eye_disease: "👁️",
      eye_disease_cat: "👁️",
      eye_disease_dog: "👁️",
      breed: "🐾",
      breed_cat: <PetFace species="cat" size={26} />,
      breed_dog: <PetFace species="dog" size={26} />,
    })[type] || "🤖";

  const getResultSummary = (prediction) => {
    const r = parseResult(prediction.result);
    if (!r) return "See result";
    return r.emotion || r.disease || r.breed || "See result";
  };

  const checkStatus = petCheckStatus(history);
  const vaccineStatus = petVaccineStatus(upcomingVaccines, petId);
  const vaccinesLine = vaccineSummary(upcomingVaccines, petId);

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

  if (gone) {
    const backToPets = () => navigation.popTo("PetHealth");
    return (
      <Screen>
        <View style={styles.topRow}>
          <BackButton onPress={() => navigation.goBack()} />
        </View>
        <EmptyState
          mascot="cat"
          tone="sky"
          title={`${petName} was removed`}
          message="This pet is no longer on your account."
          action={{ label: "See your pets", onPress: backToPets }}
        />
      </Screen>
    );
  }

  if (loadingHistory && isCacheMiss) {
    return <FullScreenLoader message="Loading pet details..." />;
  }

  const heroTone = isDog ? "butter" : isCat ? "sky" : "mint";
  const hero = theme.pastel[heroTone];
  // Species badge must contrast with the hero card (never the hero's own tone).
  const speciesTone = isDog ? "peach" : isCat ? "lavender" : "sky";
  const weightLabel = formatWeight(pet?.weight_kg);
  // Not the hero's tone, and not the species badge's.
  const weightTone = isCat ? "peach" : "lavender";
  const lastCheck = history.length ? formatDate(history[0].created_at) || "Just now" : "None yet";
  const openHistory = () => navigation.navigate("AllPredictions", { petId, petName, petSpecies });
  const onPetRemoved = () => {
    if (navigation.canGoBack()) navigation.goBack();
    else navigation.navigate("PetHealth");
  };

  return (
    <View style={styles.flex1}>
      <Screen refreshing={refreshing} onRefresh={onRefresh}>
        <View style={styles.topRow}>
          <BackButton onPress={() => navigation.goBack()} />
          <IconButton
            name="create-outline"
            variant="surface"
            size="sm"
            onPress={() => setEditing(true)}
            disabled={!pet}
            accessibilityLabel={`Edit ${petName}`}
          />
        </View>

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
              <Badge label={checkStatus.label} {...statusBadgeProps(checkStatus)} icon={checkStatus.icon} />
              {vaccineStatus ? (
                <Badge label={vaccineStatus.label} tone={vaccineStatus.tone} icon={vaccineStatus.icon} />
              ) : null}
              <Badge label={speciesLabel} tone={speciesTone} />
              {livePetBreed ? (
                <Badge label={livePetBreed} tone="mint" icon="ribbon-outline" />
              ) : null}
              {weightLabel ? (
                <Badge label={weightLabel} tone={weightTone} icon="scale-outline" />
              ) : null}
            </Animated.View>
          </View>
        </FadeInView>

        {/* Stats */}
        <View style={styles.statsRow}>
          <StatCard value={history.length} label="Health checks" icon="scan-outline" tone="lavender" countUp index={1} />
          <StatCard value={lastCheck} label="Last check" icon="time-outline" tone="mint" index={2} />
        </View>

        {/* AI health checks */}
        <SectionTitle
          title="AI health checks"
          subtitle={`Results go to ${possessive(petName)} health history`}
        />
        {AI_MODULES.length === 0 && (
          <Card tint="butter" elevated={false} style={styles.infoCard}>
            <Ionicons name="information-circle-outline" size={20} color={theme.pastel.butter.fg} />
            <Text style={[type.small, styles.flex1, { color: theme.text }]}>
              AI checks support cats and dogs.
            </Text>
          </Card>
        )}
        {AI_MODULES.map((mod, i) => (
          <ModuleCard
            key={mod.key}
            icon={mod.icon}
            iconFamily={mod.iconFamily}
            tone={mod.tone}
            title={mod.label}
            desc={mod.desc}
            index={3 + i}
            onPress={() =>
              openScan(navigation, {
                check: mod.key,
                pet: { id: petId, name: petName, species: petSpecies, avatar_url: petAvatar },
              })
            }
          />
        ))}

        <SectionTitle title="Care and records" />
        {/* Medical records (Module 7) */}
        <ModuleCard
          icon="document-text-outline"
          tone="sky"
          title="Medical records"
          desc="Vet reports, prescriptions and lab results"
          onPress={() => navigation.navigate("MedicalRecords", { petId, petName, initialTab: "history" })}
        />
        {/* Vet visits (Module 9) */}
        <ModuleCard
          icon="medkit-outline"
          tone="sky"
          title="Vet visits"
          desc={`Book or see ${possessive(petName)} visits`}
          onPress={() => navigation.navigate("ConsultationHistory", { petId, petName })}
        />
        {/* Vaccinations (Module 10) */}
        <ModuleCard
          icon="needle"
          iconFamily="mci"
          tone={vaccineStatus === null ? "butter" : vaccineStatus.tone}
          title="Vaccinations"
          desc={vaccinesLine || "Schedule, due dates and full history"}
          onPress={() => navigation.navigate("Vaccination", { petId, petName })}
        />
        {/* Nutrition (Module 8) */}
        <ModuleCard
          icon="nutrition-outline"
          tone="peach"
          title="Nutrition"
          desc={`Meals and daily goal for ${petName}`}
          onPress={() => navigation.navigate("Nutrition", { petId, petName })}
        />
        {/* Adoption: post this pet (the owner reviews the form first), or open its listing */}
        {showHomeRow ? (
          openListing ? (
            <ModuleCard
              icon="home-outline"
              tone="lavender"
              title={`${possessive(petName)} adoption listing`}
              desc="Listed for adoption. See applications and details"
              onPress={() => navigation.navigate("AdoptionDetail", { id: openListing.id })}
            />
          ) : (
            <ModuleCard
              icon="home-outline"
              tone="lavender"
              title={`Find ${petName} a new home`}
              desc="Post a listing. You check it before it goes live"
              onPress={() => navigation.navigate("PostAdoption", { petId })}
            />
          )
        ) : null}

        {/* Recent health checks */}
        <SectionTitle title="Recent health checks" />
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
            title="No checks yet"
            message={`Run a check above to start ${possessive(petName)} health history.`}
          />
        ) : (
          <Card padding={6}>
            {history.slice(0, 3).map((h, i) => {
              const conf = toNumber(h.confidence);
              const p = theme.pastel[typeTone(h.prediction_type)];
              const summary = getResultSummary(h);
              return (
                <AnimatedListItem key={h.id || i} index={i}>
                  {i > 0 ? <Divider inset /> : null}
                  <Pressable
                    onPress={openHistory}
                    accessibilityRole="button"
                    accessibilityLabel={`${checkTitle(h.prediction_type)}, ${summary}`}
                    style={({ pressed }) => [styles.histRow, pressed && styles.pressed]}
                  >
                    <View style={[styles.histBubble, { backgroundColor: p.bg, borderRadius: radius.md }]}>
                      {typeof getTypeIcon(h.prediction_type) === "string" ? (
                        <Text style={styles.histEmoji}>{getTypeIcon(h.prediction_type)}</Text>
                      ) : (
                        getTypeIcon(h.prediction_type)
                      )}
                    </View>
                    <View style={styles.flex1}>
                      <Text style={[type.caption, { color: p.fg }]}>{checkTitle(h.prediction_type)}</Text>
                      <Text style={[type.bodyStrong, { color: theme.text }]} numberOfLines={1}>
                        {summary}
                      </Text>
                      <Text style={[type.caption, { color: theme.textMuted }]}>{formatDate(h.created_at)}</Text>
                      {h.pending ? <PendingSyncBadge state={h.syncState} style={styles.pendingBadge} /> : null}
                    </View>
                    {conf != null && (
                      <Badge label={`${conf.toFixed(0)}%`} tone={conf >= 80 ? "mint" : "butter"} />
                    )}
                  </Pressable>
                </AnimatedListItem>
              );
            })}
            {history.length >= 1 && (
              <Card
                elevated={false}
                onPress={openHistory}
                accessibilityLabel="View all checks"
                style={[styles.viewAll, { backgroundColor: theme.primaryLight, borderColor: theme.primaryLight }]}
              >
                <Text style={[type.button, { color: theme.primary }]}>View all checks{' '}</Text>
                <Ionicons name="arrow-forward" size={16} color={theme.primary} />
              </Card>
            )}
          </Card>
        )}
      </Screen>

      <PetEditSheet
        visible={editing && !!pet}
        pet={pet}
        onClose={() => setEditing(false)}
        onSaved={(updated) => {
          if (!mountedRef.current || !updated) return;
          setPet(updated);
          setLivePetBreed(updated.breed || null);
        }}
        onRemoved={onPetRemoved}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  flex1: { flex: 1 },
  center: { textAlign: "center" },
  topRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: 14 },
  pressed: { opacity: 0.7 },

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
