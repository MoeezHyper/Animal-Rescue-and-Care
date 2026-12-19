import React, { useEffect, useState, useCallback, useMemo, useRef } from "react";
import { InteractionManager, View, Text, StyleSheet } from "react-native";
import { useFocusEffect, useIsFocused } from "@react-navigation/native";
import { Ionicons } from "@expo/vector-icons";
import Animated from "react-native-reanimated";
import { useTheme } from "../context/ThemeContext";
import { useAuth } from "../context/AuthContext";
import { petApi, aiApi, vaccinationApi } from "../api/index";
import { getErrorMessage } from "../api/axiosClient";
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorState,
  IconButton,
  ListRow,
  Screen,
  ScreenHeader,
  SectionTitle,
  Skeleton,
  SkeletonList,
  StatCard,
  SuccessBurst,
  enter,
  useToast,
} from "../ui";
import {
  getCachedPets,
  setCachedPets,
  getCachedAIAll,
  setCachedAIAll,
} from "../utils/petHealthCache";
import { CheckIcon } from "./ai/aiUi";
import { CHECKS, CHECK_ORDER, openChooser } from "./ai/checks";
import { scanSync, usePendingPredictions } from "../services/scanSync";
import { PendingSyncBanner } from "../components/PendingSyncBanner";
import { PetAvatar, isDogSpecies } from "../components/PetFormParts";
import PetEditSheet, { confirmRemovePet } from "../components/PetEditSheet";
import { petCheckStatus, petVaccineStatus, statusBadgeProps } from "../utils/petStatus";
import { useCachedQuery } from "../hooks/useCachedQuery";
import { qk, TTL } from "../utils/queryKeys";
import { syncVaccineReminders } from "../utils/vaccineReminders";

// Mood, Eye and Breed check tiles. Each opens the chooser ("Who is this check for?").
const AI_TOOLS = CHECK_ORDER.map((k) => ({ check: k, label: CHECKS[k].name, tone: CHECKS[k].tone }));

export default function PetHealthDashboardScreen({ navigation, route }) {
  const { theme, type, radius } = useTheme();
  const toast = useToast();
  const { user } = useAuth();
  const userId = user?.id;
  const [addBurst, setAddBurst] = useState(0);
  const [pets, setPets] = useState([]);
  const [serverHistory, setHistory] = useState([]);
  // Scans analysed on the phone whose background save hasn't finished count
  // too (they are saved as soon as the upload goes through).
  const pendingScans = usePendingPredictions();
  const history = useMemo(() => [...pendingScans, ...serverHistory], [pendingScans, serverHistory]);
  // Quick checks: scans not saved to a pet (pending ones included).
  const quickChecks = useMemo(() => history.filter((h) => !h.pet_id), [history]);
  // Checks of pets that were deleted don't count; quick checks do.
  const checkCount = useMemo(() => {
    const petIds = new Set(pets.map((p) => p.id));
    return history.filter((h) => !h.pet_id || petIds.has(h.pet_id)).length;
  }, [history, pets]);
  const [refreshing, setRefreshing] = useState(false);
  const [initialLoading, setInitialLoading] = useState(true);
  // The Add pet page sets `petAdded` on this route after saving: celebrate
  // once this screen is showing again (the list reloads on focus from the
  // invalidated cache).
  const isFocused = useIsFocused();
  const petAdded = route?.params?.petAdded;
  useEffect(() => {
    if (!petAdded || !isFocused) return;
    setAddBurst((n) => n + 1);
    navigation.setParams({ petAdded: undefined });
  }, [petAdded, isFocused, navigation]);
  const openAddPet = () => navigation.navigate("AddPet");
  const [menuPetId, setMenuPetId] = useState(null);
  const [editingPet, setEditingPet] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const mountedRef = useRef(true);
  const hasDataRef = useRef(false);

  // Vaccine badge per pet: the same cached list (and fetcher) Home uses.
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

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const load = useCallback(async ({ forceRefresh = false } = {}) => {
    try {
      // ── 1. Try AsyncStorage cache first ────────────────────────────────
      if (!forceRefresh) {
        const [cachedPets, cachedHistory] = await Promise.all([
          getCachedPets(),
          getCachedAIAll(),
        ]);
        if (cachedPets !== null && cachedHistory !== null) {
          if (!mountedRef.current) return;
          setPets(cachedPets);
          setHistory(cachedHistory);
          hasDataRef.current = true;
          setLoadError(null);
          setInitialLoading(false);
          return;
        }
      }

      // ── 2. Cache miss / forceRefresh - fetch from backend ──────────────
      // Only show full-screen spinner on the very first load (no existing data)
      if (!hasDataRef.current && mountedRef.current) {
        setInitialLoading(true);
      }
      const [petsRes, histRes] = await Promise.allSettled([
        petApi.getAll(),
        aiApi.getHistory({}),
      ]);
      if (!mountedRef.current) return;

      if (petsRes.status === "fulfilled") {
        const freshPets = petsRes.value.data.pets || [];
        setPets(freshPets);
        setCachedPets(freshPets);
        hasDataRef.current = true;
        setLoadError(null);
      } else {
        setLoadError(getErrorMessage(petsRes.reason, "Could not load your pets."));
      }
      if (histRes.status === "fulfilled") {
        const freshHistory = histRes.value.data.predictions || [];
        setHistory(freshHistory);
        setCachedAIAll(freshHistory);
      }
    } catch (e) {
      if (mountedRef.current) setLoadError(getErrorMessage(e, "Could not load your pets."));
    }
    if (mountedRef.current) setInitialLoading(false);
  }, []);

  // A background save finished: its caches were invalidated, reload.
  useEffect(() => scanSync.subscribe((event) => {
    if (event.type === "saved" && event.entry?.kind === "ai" && mountedRef.current) load();
  }), [load]);

  // Reload data every time this screen comes into focus (e.g. after AI scan).
  // Cache is invalidated by scan screens when data changes, so cache-first is safe.
  // Wait for the screen transition to finish first, so coming back from Add Pet
  // or a scan doesn't re-render this screen in the middle of the animation.
  useFocusEffect(
    useCallback(() => {
      const task = InteractionManager.runAfterInteractions(() => load());
      return () => task.cancel();
    }, [load])
  );

  const onRefresh = async () => {
    if (refreshing) return;
    setRefreshing(true);
    try {
      // Pull-to-refresh always bypasses cache for fresh data
      await Promise.all([load({ forceRefresh: true }), vaccQ.refetch().catch(() => {})]);
    } finally {
      if (mountedRef.current) setRefreshing(false);
    }
  };


  const handleDeletePet = (pet) => {
    setMenuPetId(null);
    confirmRemovePet(pet, {
      toast,
      onRemoved: () => {
        if (mountedRef.current) load({ forceRefresh: true });
      },
    });
  };

  const handleEditPet = (pet) => {
    setMenuPetId(null);
    setEditingPet(pet);
  };

  const showPetMenu = (pet) => {
    setMenuPetId(menuPetId === pet.id ? null : pet.id);
  };

  return (
    <View style={styles.flex1}>
      <Screen
        refreshing={refreshing}
        onRefresh={onRefresh}
        pattern
        scrollProps={{ onScrollBeginDrag: () => setMenuPetId(null) }}
      >
        <ScreenHeader title="Pet health" subtitle="Your pets and their health checks" />

        {/* First-load skeleton - shown only until initial data arrives */}
        {initialLoading ? (
          <View accessibilityLabel="Loading your pets..." accessibilityRole="progressbar">
            <View style={styles.statsRow}>
              <Skeleton width={null} height={112} radius={radius.lg} style={styles.flex1} />
              <Skeleton width={null} height={112} radius={radius.lg} style={styles.flex1} />
            </View>
            <Skeleton height={86} radius={radius.lg} style={styles.skeletonGap} />
            <SkeletonList count={3} />
          </View>
        ) : (
          <>
            <View style={styles.statsRow}>
              <StatCard value={pets.length} label="Pets" icon="paw" tone="mint" countUp index={0} />
              <StatCard value={checkCount} label="Health checks" icon="scan-outline" tone="lavender" countUp index={1} />
            </View>

            {/* AI health checks: pick the check here, who it's for on the next screen. */}
            <SectionTitle title="AI health checks" subtitle="Pick a check, then who it's for" />
            <View style={styles.toolsRow}>
              {AI_TOOLS.map((tool, i) => {
                const fg = theme.pastel[tool.tone].fg;
                return (
                  <Card
                    key={tool.check}
                    index={2 + i}
                    tint={tool.tone}
                    elevated={false}
                    onPress={() => openChooser(navigation, { check: tool.check })}
                    accessibilityLabel={`${tool.label}, pick who it's for`}
                    style={styles.toolCard}
                  >
                    <View style={[styles.toolIcon, { backgroundColor: theme.surface }]}>
                      <CheckIcon check={tool.check} size={22} color={fg} />
                    </View>
                    <Text style={[type.smallStrong, { color: fg }]} numberOfLines={1}>
                      {tool.label}{' '}
                    </Text>
                  </Card>
                );
              })}
            </View>

            {loadError ? (
              <ErrorState compact message={loadError} onRetry={() => load({ forceRefresh: true })} />
            ) : null}

            <PendingSyncBanner />

            {/* Your pets */}
            {/* Raised above the following cards so the Add pet burst isn't covered. */}
            <View style={styles.sectionRow} collapsable={false}>
              <SectionTitle title="Your pets" style={styles.sectionTitle} />
              <View style={styles.addSlot}>
                {/* The only Add pet button on this screen, also when there are no pets yet. */}
                <Button title="Add pet" icon="add" size="sm" onPress={openAddPet} />
                <SuccessBurst play={addBurst} size={120} />
              </View>
            </View>

            {/* Pet List */}
            {pets.length === 0 && !loadError ? (
              <EmptyState
                mascot="cat"
                title="No pets yet"
                message={"Tap Add pet above to start their health\u00A0checks."}
              />
            ) : (
              pets.map((pet, i) => {
                const petHistory = history.filter((h) => h.pet_id === pet.id);
                const checkStatus = petCheckStatus(petHistory);
                const vaccineStatus = petVaccineStatus(upcomingVaccines, pet.id);
                const menuOpen = menuPetId === pet.id;
                return (
                  <Card
                    key={pet.id}
                    index={i}
                    onPress={() =>
                      navigation.navigate("PetDetail", {
                        petId: pet.id,
                        petName: pet.name,
                        petSpecies: pet.species,
                        petBreed: pet.breed,
                        petAvatar: pet.avatar_url || null,
                      })
                    }
                    accessibilityLabel={`Open ${pet.name}, ${checkStatus.label}${vaccineStatus ? `, ${vaccineStatus.label}` : ""}`}
                  >
                    <View style={styles.petRow}>
                      <PetAvatar
                        uri={pet.avatar_url}
                        name={pet.name}
                        species={isDogSpecies(pet.species) ? "dog" : "cat"}
                        size={56}
                      />
                      <View style={styles.flex1}>
                        <Text style={[type.title, { color: theme.text }]} numberOfLines={1}>
                          {pet.name}
                        </Text>
                        <Text style={[type.small, { color: theme.textSecondary }]} numberOfLines={1}>
                          {pet.species || "Pet"}
                          {pet.breed ? ` · ${pet.breed}` : ""}
                        </Text>
                        <View style={styles.petMeta}>
                          <Badge
                            label={checkStatus.label}
                            {...statusBadgeProps(checkStatus)}
                            icon={checkStatus.icon}
                            size="sm"
                          />
                          {vaccineStatus ? (
                            <Badge
                              label={vaccineStatus.label}
                              tone={vaccineStatus.tone}
                              icon={vaccineStatus.icon}
                              size="sm"
                            />
                          ) : null}
                          {petHistory.length > 0 && (
                            <View style={styles.scanCount}>
                              <Ionicons name="sparkles" size={11} color={theme.primary} />
                              <Text style={[type.caption, { color: theme.primary }]}>
                                {petHistory.length} {petHistory.length === 1 ? "check" : "checks"}{' '}
                              </Text>
                            </View>
                          )}
                        </View>
                      </View>
                      <IconButton
                        name={menuOpen ? "close" : "ellipsis-vertical"}
                        variant={menuOpen ? "soft" : "ghost"}
                        size="sm"
                        color={menuOpen ? undefined : theme.textSecondary}
                        onPress={() => showPetMenu(pet)}
                        accessibilityLabel={menuOpen ? `Close options for ${pet.name}` : `More options for ${pet.name}`}
                      />
                    </View>
                    {menuOpen && (
                      <Animated.View
                        entering={enter()}
                        style={[styles.menuRow, { borderTopColor: theme.border }]}
                      >
                        <Button
                          title="Edit"
                          icon="create-outline"
                          variant="soft"
                          size="sm"
                          onPress={() => handleEditPet(pet)}
                          style={styles.flex1}
                        />
                        <Button
                          title="Remove"
                          icon={<Ionicons name="trash-outline" size={15} color={theme.error} />}
                          variant="secondary"
                          size="sm"
                          textStyle={{ color: theme.error }}
                          onPress={() => handleDeletePet(pet)}
                          style={styles.flex1}
                        />
                      </Animated.View>
                    )}
                  </Card>
                );
              })
            )}

            {/* Checks of strays or friends' pets (saved without a pet). */}
            {quickChecks.length > 0 ? (
              <Card padding={4} index={pets.length} style={styles.quickCard}>
                <ListRow
                  icon="flash-outline"
                  tone="lavender"
                  title={`Quick checks (${quickChecks.length})`}
                  subtitle="Checks not saved to a pet"
                  onPress={() => navigation.navigate("AllPredictions", {})}
                  accessibilityLabel={`Quick checks, ${quickChecks.length} not saved to a pet`}
                />
              </Card>
            ) : null}
          </>
        )}
      </Screen>

      <PetEditSheet
        visible={!!editingPet}
        pet={editingPet}
        onClose={() => setEditingPet(null)}
        onSaved={() => {
          if (mountedRef.current) load({ forceRefresh: true });
        }}
        onRemoved={() => {
          if (mountedRef.current) load({ forceRefresh: true });
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  flex1: { flex: 1 },

  // Loading
  skeletonGap: { marginTop: 16, marginBottom: 8 },

  // Stats + tools
  statsRow: { flexDirection: "row", gap: 12 },
  toolsRow: { flexDirection: "row", gap: 10 },
  toolCard: { flex: 1, alignItems: "center", gap: 8, paddingVertical: 14, paddingHorizontal: 6 },
  toolIcon: { width: 44, height: 44, borderRadius: 22, alignItems: "center", justifyContent: "center" },

  // Section header
  sectionRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginTop: 20,
    marginBottom: 10,
    zIndex: 10,
    elevation: 10,
  },
  sectionTitle: { marginTop: 0, marginBottom: 0, flex: 1 },
  addSlot: { alignItems: "center", justifyContent: "center" },

  // Pet cards
  petRow: { flexDirection: "row", alignItems: "center", gap: 14 },
  petMeta: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8, marginTop: 6 },
  scanCount: { flexDirection: "row", alignItems: "center", gap: 3 },
  quickCard: { marginTop: 10 },
  menuRow: {
    flexDirection: "row",
    gap: 10,
    marginTop: 14,
    paddingTop: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
});
