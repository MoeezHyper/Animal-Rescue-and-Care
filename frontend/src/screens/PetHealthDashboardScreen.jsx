import React, { useEffect, useState, useCallback, useMemo, useRef } from "react";
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  Pressable,
  Alert,
  BackHandler,
  KeyboardAvoidingView,
} from "react-native";
import { useFocusEffect, useIsFocused } from "@react-navigation/native";
import { Ionicons, MaterialCommunityIcons } from "@expo/vector-icons";
import Animated, {
  FadeIn,
  FadeOut,
  interpolateColor,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { useTheme } from "../context/ThemeContext";
import { petApi, aiApi } from "../api/index";
import { getErrorMessage } from "../api/axiosClient";
import {
  AnimatedPressable,
  Avatar,
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorState,
  IconButton,
  Input,
  Screen,
  ScreenHeader,
  SectionTitle,
  Skeleton,
  SkeletonList,
  StatCard,
  SuccessBurst,
  enter,
  exitFade,
  sheetIn,
  sheetOut,
  usePressScale,
  useToast,
} from "../ui";
import {
  getCachedPets,
  setCachedPets,
  getCachedAIAll,
  setCachedAIAll,
  invalidatePetsCache,
  invalidateAICache,
} from "../utils/petHealthCache";
import { pickImageAsset, imageFilePart, parseResult } from "./ai/aiHelpers";
import { KEYBOARD_BEHAVIOR } from "../utils/screenHelpers";
import { scanSync, usePendingPredictions } from "../services/scanSync";
import { PendingSyncBanner } from "../components/PendingSyncBanner";

const isDogSpecies = (species) => String(species || "").toLowerCase() === "dog";

// Age input → value for `age_years`: "" when blank (the backend stores NULL),
// a number 0–100, or null when the text is not a valid age.
const parseAgeInput = (text) => {
  const trimmed = String(text || "").trim().replace(",", ".");
  if (!trimmed) return "";
  const n = Number(trimmed);
  return Number.isFinite(n) && n >= 0 && n <= 100 ? n : null;
};

const INVALID_AGE_MESSAGE = "Enter your pet's age in years (e.g. 3, or 0.25 for a 3-month-old).";

// Multipart body for POST/PUT /pets — the backend reads the photo from 'avatar'.
const buildPetFormData = (fields, avatarAsset) => {
  const fd = new FormData();
  Object.entries(fields).forEach(([key, value]) => {
    fd.append(key, value == null ? "" : String(value));
  });
  if (avatarAsset) fd.append("avatar", imageFilePart(avatarAsset, "avatar"));
  return fd;
};

// Health status → Badge look (labels unchanged).
const HEALTH_LOOK = {
  Critical: { tone: "rose", icon: "medkit" },
  "Needs Attention": { tone: "butter", icon: "alert-circle" },
  Healthy: { tone: "mint", icon: "heart" },
};

const AI_TOOLS = [
  { icon: "mic-outline", label: "Emotion", screen: "EmotionDetection" },
  { icon: "eye-outline", label: "Eye Check", screen: "EyeDisease" },
  { icon: "dna", family: "mci", label: "Breed", screen: "BreedDetection" },
];

// Big Cat / Dog selector tile with an animated fill (local primitive).
function SpeciesTile({ label, emoji, tone, selected, onPress, compact }) {
  const { theme, type, radius, motion } = useTheme();
  const p = theme.pastel[tone];
  const { animatedStyle, handlers } = usePressScale(0.97);
  const on = useSharedValue(selected ? 1 : 0);
  useEffect(() => {
    on.value = withTiming(selected ? 1 : 0, { duration: motion.duration.base });
  }, [selected, on, motion.duration.base]);
  const offBg = theme.surface;
  const offBorder = theme.border;
  const fill = useAnimatedStyle(() => ({
    backgroundColor: interpolateColor(on.value, [0, 1], [offBg, p.bg]),
    borderColor: interpolateColor(on.value, [0, 1], [offBorder, p.fg]),
  }));
  const pop = useAnimatedStyle(() => ({ transform: [{ scale: 1 + on.value * 0.15 }] }));
  return (
    <AnimatedPressable
      onPress={onPress}
      {...handlers}
      accessibilityRole="radio"
      accessibilityLabel={label}
      accessibilityState={{ selected }}
      style={[styles.speciesTile, compact && styles.speciesTileCompact, { borderRadius: radius.md }, fill, animatedStyle]}
    >
      <Animated.Text style={[styles.speciesEmoji, pop]}>{emoji}</Animated.Text>
      <Text style={[type.bodyStrong, { color: selected ? p.fg : theme.textSecondary }]}>{label}{' '}</Text>
      {selected ? <Ionicons name="checkmark-circle" size={16} color={p.fg} /> : null}
    </AnimatedPressable>
  );
}

function SpeciesToggle({ value, onChange, compact }) {
  return (
    <View style={styles.speciesRow} accessibilityRole="radiogroup">
      <SpeciesTile label="Cat" emoji="🐱" tone="sky" selected={value === "Cat"} onPress={() => onChange("Cat")} compact={compact} />
      <SpeciesTile label="Dog" emoji="🐶" tone="butter" selected={value === "Dog"} onPress={() => onChange("Dog")} compact={compact} />
    </View>
  );
}

// Dashed "add a photo" row with a live avatar preview (local primitive).
function PhotoPickRow({ uri, species, name, label, onPress, size = 48 }) {
  const { theme, type, radius } = useTheme();
  const { animatedStyle, handlers } = usePressScale(0.98);
  return (
    <AnimatedPressable
      onPress={onPress}
      {...handlers}
      accessibilityRole="button"
      accessibilityLabel={label}
      style={[
        styles.photoRow,
        { borderColor: theme.primarySoft, backgroundColor: theme.primaryLight, borderRadius: radius.md },
        animatedStyle,
      ]}
    >
      <Avatar
        uri={uri}
        name={name}
        species={String(species || "").toLowerCase()}
        tone={species === "Dog" ? "butter" : "sky"}
        size={size}
      />
      <Text style={[type.bodyStrong, styles.flex1, { color: theme.primary }]}>{label}</Text>
      <View style={[styles.photoIcon, { backgroundColor: theme.surface }]}>
        <Ionicons name="camera-outline" size={18} color={theme.primary} />
      </View>
    </AnimatedPressable>
  );
}

export default function PetHealthDashboardScreen({ navigation, route }) {
  const { theme, type, radius, shadow } = useTheme();
  const toast = useToast();
  const [addBurst, setAddBurst] = useState(0);
  const [pets, setPets] = useState([]);
  const [serverHistory, setHistory] = useState([]);
  // Scans analysed on the phone whose background save hasn't finished count
  // too (they are saved as soon as the upload goes through).
  const pendingScans = usePendingPredictions();
  const history = useMemo(() => [...pendingScans, ...serverHistory], [pendingScans, serverHistory]);
  const [refreshing, setRefreshing] = useState(false);
  const [initialLoading, setInitialLoading] = useState(true);
  const [showAddForm, setShowAddForm] = useState(false);
  // Opened from Home's "Add pet" card: show the add form straight away, once.
  const openAdd = route?.params?.openAdd;
  useEffect(() => {
    if (!openAdd) return;
    setShowAddForm(true);
    navigation.setParams({ openAdd: undefined });
  }, [openAdd, navigation]);
  const [newPetName, setNewPetName] = useState("");
  const [newPetSpecies, setNewPetSpecies] = useState("Cat");
  const [newPetBreed, setNewPetBreed] = useState("");
  const [newPetAge, setNewPetAge] = useState("");
  const [newPetPhoto, setNewPetPhoto] = useState(null);
  const [addingPet, setAddingPet] = useState(false);
  const [menuPetId, setMenuPetId] = useState(null);
  const [editingPet, setEditingPet] = useState(null);
  const [editName, setEditName] = useState("");
  const [editBreed, setEditBreed] = useState("");
  const [editAge, setEditAge] = useState("");
  const [editSpecies, setEditSpecies] = useState("Cat");
  const [editPhoto, setEditPhoto] = useState(null);
  const [savingEdit, setSavingEdit] = useState(false);
  const [loadError, setLoadError] = useState(null);
  const mountedRef = useRef(true);
  const hasDataRef = useRef(false);
  const submittingRef = useRef(false);
  const deletingRef = useRef(false);
  // Tab screens stay mounted in the background; only handle Back while focused.
  const isFocused = useIsFocused();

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

      // ── 2. Cache miss / forceRefresh — fetch from backend ──────────────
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
  useFocusEffect(
    useCallback(() => {
      load();
    }, [load])
  );

  const onRefresh = async () => {
    if (refreshing) return;
    setRefreshing(true);
    try {
      // Pull-to-refresh always bypasses cache for fresh data
      await load({ forceRefresh: true });
    } finally {
      if (mountedRef.current) setRefreshing(false);
    }
  };


  const handleAddPet = async () => {
    const trimmed = newPetName.trim();
    if (!trimmed) {
      return Alert.alert("Name Required", "Please enter a name for your pet.");
    }
    const age = parseAgeInput(newPetAge);
    if (age === null) return Alert.alert("Invalid Age", INVALID_AGE_MESSAGE);
    // Ref guard: a fast double tap can fire before `addingPet` re-renders the button.
    if (submittingRef.current) return;
    submittingRef.current = true;
    setAddingPet(true);
    try {
      await petApi.create(
        buildPetFormData(
          { name: trimmed, species: newPetSpecies, breed: newPetBreed.trim(), age_years: age },
          newPetPhoto,
        ),
      );
      setNewPetName("");
      setNewPetSpecies("Cat");
      setNewPetBreed("");
      setNewPetAge("");
      setNewPetPhoto(null);
      setShowAddForm(false);
      setAddBurst((n) => n + 1);
      toast.success(`${trimmed} joined the family! 🐾`);
      // Invalidate pets cache then force a fresh load
      await invalidatePetsCache();
      await load({ forceRefresh: true });
    } catch (err) {
      Alert.alert("Error", getErrorMessage(err, "Failed to add pet."));
    } finally {
      submittingRef.current = false;
      if (mountedRef.current) setAddingPet(false);
    }
  };


  const handleDeletePet = (pet) => {
    setMenuPetId(null);
    Alert.alert(
      "Remove Pet",
      `Are you sure you want to remove "${pet.name}"? All AI predictions linked to this pet will also be deleted.`,
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Delete",
          style: "destructive",
          onPress: async () => {
            if (deletingRef.current) return;
            deletingRef.current = true;
            try {
              await petApi.delete(pet.id);
              // Invalidate pets + AI caches for this pet, then reload fresh
              await Promise.all([
                invalidatePetsCache(),
                invalidateAICache(pet.id),
              ]);
              await load({ forceRefresh: true });
            } catch (err) {
              Alert.alert("Error", getErrorMessage(err, "Failed to delete pet."));
            } finally {
              deletingRef.current = false;
            }
          },
        },
      ]
    );
  };


  const handleEditPet = (pet) => {
    setMenuPetId(null);
    setEditingPet(pet);
    setEditName(pet.name);
    setEditBreed(pet.breed || "");
    setEditAge(pet.age_years == null ? "" : String(pet.age_years));
    setEditSpecies(isDogSpecies(pet.species) ? "Dog" : "Cat");
    setEditPhoto(null);
  };

  const closeEdit = () => {
    if (savingEdit) return;
    setEditingPet(null);
    setEditPhoto(null);
  };

  // The edit sheet is an in-screen overlay (not an RN <Modal>), so Android's
  // back button has to be wired up by hand: close the sheet instead of leaving.
  useEffect(() => {
    if (!editingPet || !isFocused) return undefined;
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      if (!savingEdit) {
        setEditingPet(null);
        setEditPhoto(null);
      }
      return true;
    });
    return () => sub.remove();
  }, [editingPet, savingEdit, isFocused]);

  const choosePhoto = (onPicked) => {
    Alert.alert("Pet Photo", "Choose a photo source", [
      { text: "Camera", onPress: async () => onPicked(await pickImageAsset(true, { allowsEditing: true, aspect: [1, 1], quality: 0.7 })) },
      { text: "Gallery", onPress: async () => onPicked(await pickImageAsset(false, { allowsEditing: true, aspect: [1, 1], quality: 0.7 })) },
      { text: "Cancel", style: "cancel" },
    ]);
  };

  const handleRenamePet = async () => {
    const trimmed = editName.trim();
    if (!trimmed) {
      return Alert.alert("Name Required", "Please enter a name for your pet.");
    }
    if (savingEdit || submittingRef.current) return;
    const age = parseAgeInput(editAge);
    if (age === null) return Alert.alert("Invalid Age", INVALID_AGE_MESSAGE);
    submittingRef.current = true;
    setSavingEdit(true);
    try {
      await petApi.update(
        editingPet.id,
        buildPetFormData(
          { name: trimmed, species: editSpecies, breed: editBreed.trim(), age_years: age },
          editPhoto,
        ),
      );
      setEditingPet(null);
      toast.success("Pet details saved");
      setEditName("");
      setEditBreed("");
      setEditAge("");
      setEditPhoto(null);
      // Invalidate pets cache then force a fresh load
      await invalidatePetsCache();
      await load({ forceRefresh: true });
    } catch (err) {
      Alert.alert("Error", getErrorMessage(err, "Failed to update pet details."));
    } finally {
      submittingRef.current = false;
      if (mountedRef.current) setSavingEdit(false);
    }
  };


  const showPetMenu = (pet) => {
    setMenuPetId(menuPetId === pet.id ? null : pet.id);
  };

  // Compute health status for a pet based on its AI prediction history
  const getHealthStatus = (petHistory) => {
    // Check last eye disease scan
    const lastEyeScan = petHistory.find((h) =>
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
    const lastEmotionScan = petHistory.find((h) =>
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

  const lavender = theme.pastel.lavender;

  return (
    <View style={styles.flex1}>
      {/* Android runs edge-to-edge (the window isn't resized for the keyboard),
          so the inline Add Pet form needs keyboard padding on both platforms.
          Screen's own iOS-only avoider is turned off to avoid double padding. */}
      <KeyboardAvoidingView style={styles.flex1} behavior={KEYBOARD_BEHAVIOR}>
      <Screen
        refreshing={refreshing}
        onRefresh={onRefresh}
        pattern
        keyboard={false}
        scrollProps={{ onScrollBeginDrag: () => setMenuPetId(null) }}
      >
        <ScreenHeader
          title="Pet Health Dashboard"
          emoji="🐾"
          subtitle="Manage your pets and track AI-powered health analysis"
        />

        {/* First-load skeleton — shown only until initial data arrives */}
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
              <StatCard value={history.length} label="AI Scans" icon="scan-outline" tone="lavender" countUp index={1} />
            </View>

            {/* Quick AI health checks (pet can be chosen on the next screen) */}
            <SectionTitle title="AI Health Checks" icon="sparkles" subtitle="Pick a check, then choose your pet" />
            <View style={styles.toolsRow}>
              {AI_TOOLS.map((tool, i) => {
                const Icon = tool.family === "mci" ? MaterialCommunityIcons : Ionicons;
                return (
                  <Card
                    key={tool.screen}
                    index={2 + i}
                    tint="lavender"
                    elevated={false}
                    onPress={() => navigation.navigate(tool.screen)}
                    accessibilityLabel={tool.label}
                    style={styles.toolCard}
                  >
                    <View style={[styles.toolIcon, { backgroundColor: theme.surface }]}>
                      <Icon name={tool.icon} size={22} color={lavender.fg} />
                    </View>
                    <Text style={[type.smallStrong, { color: lavender.fg }]} numberOfLines={1}>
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

            {/* My Pets Section */}
            {/* Raised above the following cards so the Add Pet burst isn't covered. */}
            <View style={styles.sectionRow} collapsable={false}>
              <SectionTitle title="My Pets" icon="heart" style={styles.sectionTitle} />
              <View style={styles.addSlot}>
                {showAddForm ? (
                  <IconButton
                    name="close"
                    variant="danger"
                    size="sm"
                    onPress={() => setShowAddForm(false)}
                    accessibilityLabel="Close add pet form"
                  />
                ) : (
                  <Button title="Add Pet" icon="add" size="sm" onPress={() => setShowAddForm(true)} />
                )}
                <SuccessBurst play={addBurst} size={120} />
              </View>
            </View>

            {/* Add Pet Form */}
            {showAddForm && (
              <Animated.View entering={enter()} exiting={exitFade()}>
                <Card style={styles.addFormCard}>
                  <View style={styles.formHeader}>
                    <View style={[styles.formHeaderIcon, { backgroundColor: theme.primaryLight, borderRadius: radius.md }]}>
                      <Ionicons name="paw" size={18} color={theme.primary} />
                    </View>
                    <View style={styles.flex1}>
                      <Text style={[type.title, { color: theme.text }]}>New furry friend</Text>
                      <Text style={[type.small, { color: theme.textSecondary }]}>Only the name is required.</Text>
                    </View>
                  </View>

                  <Input
                    label="Pet Name"
                    placeholder="e.g. Buddy, Whiskers..."
                    leftIcon="paw-outline"
                    value={newPetName}
                    onChangeText={setNewPetName}
                    autoCapitalize="words"
                    autoFocus
                  />
                  <Input
                    label="Breed (optional)"
                    placeholder="Unknown? Use Breed Detection later"
                    leftIcon="ribbon-outline"
                    value={newPetBreed}
                    onChangeText={setNewPetBreed}
                    autoCapitalize="words"
                  />
                  <Input
                    label="Age in years (optional)"
                    placeholder="e.g. 2, or 0.25 for a 3-month-old"
                    leftIcon="calendar-outline"
                    value={newPetAge}
                    onChangeText={setNewPetAge}
                    keyboardType="decimal-pad"
                    maxLength={5}
                  />

                  <PhotoPickRow
                    uri={newPetPhoto?.uri}
                    species={newPetSpecies}
                    name={newPetName}
                    label={newPetPhoto ? "Change photo" : "Add a photo (optional)"}
                    onPress={() => choosePhoto((asset) => asset && setNewPetPhoto(asset))}
                  />

                  <Text style={[type.smallStrong, styles.fieldLabel, { color: theme.text }]}>Species</Text>
                  <SpeciesToggle value={newPetSpecies} onChange={setNewPetSpecies} />

                  <Button
                    title={addingPet ? "Adding..." : "Add Pet"}
                    icon="checkmark-circle"
                    onPress={handleAddPet}
                    disabled={addingPet || !newPetName.trim()}
                    loading={addingPet}
                    fullWidth
                    style={styles.formCta}
                  />
                </Card>
              </Animated.View>
            )}

            {/* Pet List */}
            {pets.length === 0 && !showAddForm && !loadError ? (
              <EmptyState
                mascot="cat"
                title="No pets yet"
                message="Add your first pet to start using AI health tools 🐾"
                action={{ label: "Add Pet", icon: "add", onPress: () => setShowAddForm(true) }}
              />
            ) : (
              pets.map((pet, i) => {
                const petHistory = history.filter((h) => h.pet_id === pet.id);
                const healthStatus = getHealthStatus(petHistory);
                const look = HEALTH_LOOK[healthStatus.label] || HEALTH_LOOK.Healthy;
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
                    accessibilityLabel={`Open ${pet.name}, ${healthStatus.label}`}
                  >
                    <View style={styles.petRow}>
                      <Avatar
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
                          <Badge label={healthStatus.label} tone={look.tone} icon={look.icon} size="sm" />
                          {petHistory.length > 0 && (
                            <View style={styles.scanCount}>
                              <Ionicons name="sparkles" size={11} color={theme.primary} />
                              <Text style={[type.caption, { color: theme.primary }]}>
                                {petHistory.length} AI scan
                                {petHistory.length !== 1 ? "s" : ""}{' '}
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
          </>
        )}
      </Screen>
      </KeyboardAvoidingView>

      {/* Edit Pet sheet — an absolutely-positioned overlay instead of an RN
          <Modal>: in dev builds, hardware-keyboard presses inside a Modal also
          reach the dev-menu shortcut handler, so typing "rr" reloaded the app. */}
      {editingPet && (
        <Animated.View
          entering={FadeIn.duration(180)}
          exiting={FadeOut.duration(180)}
          style={[styles.overlayRoot, { backgroundColor: theme.overlay }]}
        >
          <Pressable
            style={StyleSheet.absoluteFill}
            onPress={closeEdit}
            accessibilityRole="button"
            accessibilityLabel="Close"
          />
          {/* Android runs edge-to-edge (the window isn't resized for the
              keyboard), so pad on both platforms; the sheet scrolls when the
              keyboard leaves too little room for it. */}
          <KeyboardAvoidingView
            style={styles.sheetHost}
            behavior={KEYBOARD_BEHAVIOR}
            pointerEvents="box-none"
          >
            <Animated.View
              entering={sheetIn()}
              exiting={sheetOut()}
              style={[
                styles.sheet,
                {
                  backgroundColor: theme.card,
                  borderTopLeftRadius: radius.xxl,
                  borderTopRightRadius: radius.xxl,
                  borderColor: theme.border,
                },
                shadow.lg,
              ]}
              onStartShouldSetResponder={() => true}
            >
              <View style={[styles.grabber, { backgroundColor: theme.borderStrong }]} />
              <ScrollView
                contentContainerStyle={styles.sheetScroll}
                keyboardShouldPersistTaps="handled"
                bounces={false}
              >
                <View style={styles.sheetHeader}>
                  <Text style={[type.h2, styles.flex1, { color: theme.text }]} accessibilityRole="header">
                    ✏️ Edit Pet Details
                  </Text>
                  <IconButton
                    name="close"
                    variant="surface"
                    size="sm"
                    onPress={closeEdit}
                    disabled={savingEdit}
                    accessibilityLabel="Close"
                  />
                </View>

                <PhotoPickRow
                  uri={editPhoto?.uri || editingPet.avatar_url}
                  species={editSpecies}
                  name={editName || editingPet.name}
                  size={52}
                  label={editPhoto || editingPet.avatar_url ? "Change photo" : "Add a photo"}
                  onPress={() => choosePhoto((asset) => asset && setEditPhoto(asset))}
                />

                <Input
                  label="Pet Name"
                  value={editName}
                  onChangeText={setEditName}
                  placeholder="New name"
                  leftIcon="paw-outline"
                  autoCapitalize="words"
                  autoFocus
                />
                <Input
                  label="Breed"
                  value={editBreed}
                  onChangeText={setEditBreed}
                  placeholder="Breed"
                  leftIcon="ribbon-outline"
                  autoCapitalize="words"
                />
                <Input
                  label="Age in years"
                  value={editAge}
                  onChangeText={setEditAge}
                  placeholder="e.g. 2, or 0.25 for a 3-month-old"
                  leftIcon="calendar-outline"
                  keyboardType="decimal-pad"
                  maxLength={5}
                />

                <Text style={[type.smallStrong, styles.fieldLabel, { color: theme.text }]}>Species</Text>
                <SpeciesToggle value={editSpecies} onChange={setEditSpecies} compact />

                <View style={styles.sheetBtnRow}>
                  <Button
                    title="Cancel"
                    onPress={closeEdit}
                    variant="secondary"
                    disabled={savingEdit}
                    style={styles.flex1}
                  />
                  <Button
                    title="Save"
                    icon="checkmark-circle"
                    onPress={handleRenamePet}
                    disabled={!editName.trim()}
                    loading={savingEdit}
                    style={styles.flex1}
                  />
                </View>
              </ScrollView>
            </Animated.View>
          </KeyboardAvoidingView>
        </Animated.View>
      )}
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

  // Add form
  addFormCard: { marginBottom: 10 },
  formHeader: { flexDirection: "row", alignItems: "center", gap: 12, marginBottom: 14 },
  formHeaderIcon: { width: 38, height: 38, alignItems: "center", justifyContent: "center" },
  fieldLabel: { marginTop: 14, marginBottom: 8 },
  formCta: { marginTop: 18 },

  // Photo picker
  photoRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    marginTop: 4,
    padding: 10,
    borderWidth: 1.5,
    borderStyle: "dashed",
  },
  photoIcon: { width: 34, height: 34, borderRadius: 17, alignItems: "center", justifyContent: "center" },

  // Species
  speciesRow: { flexDirection: "row", gap: 10 },
  speciesTile: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingVertical: 14,
    borderWidth: 2,
  },
  speciesTileCompact: { paddingVertical: 10 },
  speciesEmoji: { fontSize: 22 },

  // Pet cards
  petRow: { flexDirection: "row", alignItems: "center", gap: 14 },
  petMeta: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8, marginTop: 6 },
  scanCount: { flexDirection: "row", alignItems: "center", gap: 3 },
  menuRow: {
    flexDirection: "row",
    gap: 10,
    marginTop: 14,
    paddingTop: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
  },

  // Edit sheet (in-screen overlay)
  overlayRoot: {
    ...StyleSheet.absoluteFillObject,
    zIndex: 1000,
    elevation: 1000,
  },
  sheetHost: { flex: 1, justifyContent: "flex-end" },
  sheet: {
    width: "100%",
    maxHeight: "92%",
    flexShrink: 1,
    borderWidth: 1,
    borderBottomWidth: 0,
    overflow: "hidden",
  },
  grabber: { width: 44, height: 5, borderRadius: 3, alignSelf: "center", marginTop: 10 },
  sheetScroll: { padding: 20, paddingTop: 12, paddingBottom: 28 },
  sheetHeader: { flexDirection: "row", alignItems: "center", gap: 12, marginBottom: 14 },
  sheetBtnRow: { flexDirection: "row", gap: 10, marginTop: 20 },
});
