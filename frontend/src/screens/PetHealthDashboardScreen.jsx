import React, { useEffect, useState, useCallback, useRef } from "react";
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  TouchableOpacity,
  RefreshControl,
  TextInput,
  Alert,
  ActivityIndicator,
  Modal,
  Image,
} from "react-native";
import { useFocusEffect } from "@react-navigation/native";
import { useTheme } from "../context/ThemeContext";
import { petApi, aiApi } from "../api/index";
import { Card } from "../components/Card";
import { Button } from "../components/Button";
import {
  getCachedPets,
  setCachedPets,
  getCachedAIAll,
  setCachedAIAll,
  invalidatePetsCache,
  invalidateAICache,
} from "../utils/petHealthCache";
import { pickImageAsset, imageFilePart, parseResult } from "./ai/aiHelpers";

const isDogSpecies = (species) => String(species || "").toLowerCase() === "dog";

// Multipart body for POST/PUT /pets — the backend reads the photo from 'avatar'.
const buildPetFormData = (fields, avatarAsset) => {
  const fd = new FormData();
  Object.entries(fields).forEach(([key, value]) => {
    fd.append(key, value == null ? "" : String(value));
  });
  if (avatarAsset) fd.append("avatar", imageFilePart(avatarAsset, "avatar"));
  return fd;
};

const PetAvatar = ({ pet, uri, size = 44, style }) => {
  const src = uri || pet?.avatar_url;
  if (src) {
    return (
      <Image
        source={{ uri: src }}
        style={[{ width: size, height: size, borderRadius: size / 2 }, style]}
      />
    );
  }
  return (
    <Text style={[{ fontSize: size * 0.8 }, style]}>
      {isDogSpecies(pet?.species) ? "🐶" : "🐱"}
    </Text>
  );
};


export default function PetHealthDashboardScreen({ navigation }) {
  const { theme } = useTheme();
  const [pets, setPets] = useState([]);
  const [history, setHistory] = useState([]);
  const [refreshing, setRefreshing] = useState(false);
  const [initialLoading, setInitialLoading] = useState(true);
  const [showAddForm, setShowAddForm] = useState(false);
  const [newPetName, setNewPetName] = useState("");
  const [newPetSpecies, setNewPetSpecies] = useState("Cat");
  const [newPetBreed, setNewPetBreed] = useState("");
  const [newPetPhoto, setNewPetPhoto] = useState(null);
  const [addingPet, setAddingPet] = useState(false);
  const [menuPetId, setMenuPetId] = useState(null);
  const [editingPet, setEditingPet] = useState(null);
  const [editName, setEditName] = useState("");
  const [editBreed, setEditBreed] = useState("");
  const [editSpecies, setEditSpecies] = useState("Cat");
  const [editPhoto, setEditPhoto] = useState(null);
  const [savingEdit, setSavingEdit] = useState(false);
  const [loadError, setLoadError] = useState(null);
  const mountedRef = useRef(true);
  const hasDataRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Reload data every time this screen comes into focus (e.g. after AI scan).
  // Cache is invalidated by scan screens when data changes, so cache-first is safe.
  useFocusEffect(
    useCallback(() => {
      load();
    }, [])
  );

  const load = async ({ forceRefresh = false } = {}) => {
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
        setLoadError(petsRes.reason?.message || "Could not load your pets.");
      }
      if (histRes.status === "fulfilled") {
        const freshHistory = histRes.value.data.predictions || [];
        setHistory(freshHistory);
        setCachedAIAll(freshHistory);
      }
    } catch (e) {
      if (mountedRef.current) setLoadError(e?.message || "Could not load your pets.");
    }
    if (mountedRef.current) setInitialLoading(false);
  };


  const onRefresh = async () => {
    setRefreshing(true);
    // Pull-to-refresh always bypasses cache for fresh data
    await load({ forceRefresh: true });
    setRefreshing(false);
  };


  const handleAddPet = async () => {
    const trimmed = newPetName.trim();
    if (!trimmed) {
      return Alert.alert("Name Required", "Please enter a name for your pet.");
    }
    setAddingPet(true);
    try {
      await petApi.create(
        buildPetFormData(
          { name: trimmed, species: newPetSpecies, breed: newPetBreed.trim() },
          newPetPhoto,
        ),
      );
      setNewPetName("");
      setNewPetSpecies("Cat");
      setNewPetBreed("");
      setNewPetPhoto(null);
      setShowAddForm(false);
      // Invalidate pets cache then force a fresh load
      await invalidatePetsCache();
      await load({ forceRefresh: true });
    } catch (err) {
      Alert.alert("Error", err?.message || "Failed to add pet.");
    } finally {
      setAddingPet(false);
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
            try {
              await petApi.delete(pet.id);
              // Invalidate pets + AI caches for this pet, then reload fresh
              await Promise.all([
                invalidatePetsCache(),
                invalidateAICache(pet.id),
              ]);
              await load({ forceRefresh: true });
            } catch (err) {
              Alert.alert("Error", err?.message || "Failed to delete pet.");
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
    setEditSpecies(isDogSpecies(pet.species) ? "Dog" : "Cat");
    setEditPhoto(null);
  };

  const closeEdit = () => {
    if (savingEdit) return;
    setEditingPet(null);
    setEditPhoto(null);
  };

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
    if (savingEdit) return;
    setSavingEdit(true);
    try {
      await petApi.update(
        editingPet.id,
        buildPetFormData(
          { name: trimmed, species: editSpecies, breed: editBreed.trim() },
          editPhoto,
        ),
      );
      setEditingPet(null);
      setEditName("");
      setEditBreed("");
      setEditPhoto(null);
      // Invalidate pets cache then force a fresh load
      await invalidatePetsCache();
      await load({ forceRefresh: true });
    } catch (err) {
      Alert.alert("Error", err?.message || "Failed to update pet details.");
    } finally {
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
        return { label: "Critical", color: "#fecaca", textColor: "#991b1b", emoji: "🔴" };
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
        return { label: "Needs Attention", color: "#fef3c7", textColor: "#92400e", emoji: "🟡" };
      }
    }

    return { label: "Healthy", color: "#d1fae5", textColor: "#065f46", emoji: "🟢" };
  };

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: theme.background }}
      contentContainerStyle={styles.container}
      onScrollBeginDrag={() => setMenuPetId(null)}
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
      <Text style={[styles.title, { color: theme.text }]}>
        🐾 Pet Health Dashboard
      </Text>
      <Text style={[styles.subtitle, { color: theme.textSecondary }]}>
        Manage your pets and track AI-powered health analysis
      </Text>

      {/* First-load spinner — shown only until initial data arrives */}
      {initialLoading ? (
        <View style={styles.loadingContainer}>
          <ActivityIndicator size="large" color={theme.primary} />
          <Text style={[styles.loadingText, { color: theme.textSecondary }]}>
            Loading your pets...
          </Text>
        </View>
      ) : (
        <>

      <View style={styles.statsRow}>
        <Card style={styles.statCard}>
          <Text style={[styles.emoji, { color: theme.primary }]}>✦</Text>
          <Text style={[styles.statNum, { color: theme.text }]}>
            {pets.length}
          </Text>
          <Text style={[styles.statLabel, { color: theme.textSecondary }]}>
            Pets
          </Text>
        </Card>
        <Card style={styles.statCard}>
          <Text style={[styles.emoji, { color: theme.primary }]}>⛶</Text>
          <Text style={[styles.statNum, { color: theme.text }]}>
            {history.length}
          </Text>
          <Text style={[styles.statLabel, { color: theme.textSecondary }]}>
            AI Scans
          </Text>
        </Card>
      </View>

      {/* Quick AI health checks (pet can be chosen on the next screen) */}
      <View style={styles.toolsRow}>
        {[
          { emoji: "🎙️", label: "Emotion", screen: "EmotionDetection" },
          { emoji: "👁️", label: "Eye Check", screen: "EyeDisease" },
          { emoji: "🧬", label: "Breed", screen: "BreedDetection" },
        ].map((tool) => (
          <TouchableOpacity
            key={tool.screen}
            style={{ flex: 1 }}
            activeOpacity={0.8}
            onPress={() => navigation.navigate(tool.screen)}
          >
            <Card style={styles.toolCard}>
              <Text style={styles.toolEmoji}>{tool.emoji}</Text>
              <Text style={[styles.toolLabel, { color: theme.text }]}>{tool.label}</Text>
            </Card>
          </TouchableOpacity>
        ))}
      </View>

      {loadError && (
        <TouchableOpacity onPress={() => load({ forceRefresh: true })} activeOpacity={0.8}>
          <Card style={[styles.errorCard, { borderColor: theme.error }]}>
            <Text style={[styles.errorText, { color: theme.error }]}>
              {loadError} — tap to retry
            </Text>
          </Card>
        </TouchableOpacity>
      )}

      {/* My Pets Section */}
      <View style={styles.sectionRow}>
        <Text style={[styles.sectionTitle, { color: theme.text }]}>
          My Pets
        </Text>
        <TouchableOpacity
          onPress={() => setShowAddForm(!showAddForm)}
          style={[
            styles.addBtn,
            { backgroundColor: showAddForm ? theme.error : theme.primary },
          ]}
        >
          <Text style={styles.addBtnText}>
            {showAddForm ? "✕" : "+ Add Pet"}
          </Text>
        </TouchableOpacity>
      </View>

      {/* Add Pet Form */}
      {showAddForm && (
        <Card style={styles.addFormCard}>
          <Text style={[styles.formLabel, { color: theme.text }]}>
            Pet Name
          </Text>
          <TextInput
            style={[
              styles.input,
              {
                color: theme.text,
                borderColor: theme.border,
                backgroundColor: theme.surface || theme.background,
              },
            ]}
            placeholder="e.g. Buddy, Whiskers..."
            placeholderTextColor={theme.textSecondary}
            value={newPetName}
            onChangeText={setNewPetName}
            autoFocus
          />

          <Text
            style={[styles.formLabel, { color: theme.text, marginTop: 12 }]}
          >
            Breed (optional)
          </Text>
          <TextInput
            style={[
              styles.input,
              {
                color: theme.text,
                borderColor: theme.border,
                backgroundColor: theme.surface || theme.background,
              },
            ]}
            placeholder="Unknown? Use Breed Detection later"
            placeholderTextColor={theme.textSecondary}
            value={newPetBreed}
            onChangeText={setNewPetBreed}
          />

          <TouchableOpacity
            onPress={() => choosePhoto((asset) => asset && setNewPetPhoto(asset))}
            style={[styles.photoRow, { borderColor: theme.border }]}
            activeOpacity={0.8}
          >
            <PetAvatar pet={{ species: newPetSpecies }} uri={newPetPhoto?.uri} size={40} />
            <Text style={[styles.photoText, { color: theme.primary }]}>
              {newPetPhoto ? "Change photo" : "Add a photo (optional)"}
            </Text>
          </TouchableOpacity>

          <Text
            style={[styles.formLabel, { color: theme.text, marginTop: 12 }]}
          >
            Species
          </Text>
          <View style={styles.speciesRow}>
            <TouchableOpacity
              onPress={() => setNewPetSpecies("Cat")}
              style={[
                styles.speciesBtn,
                newPetSpecies === "Cat" && [
                  styles.speciesBtnActive,
                  { backgroundColor: "#dbeafe", borderColor: "#3b82f6" },
                ],
                newPetSpecies !== "Cat" && { borderColor: theme.border },
              ]}
            >
              <Text style={styles.speciesEmoji}>🐱</Text>
              <Text
                style={[
                  styles.speciesLabel,
                  {
                    color:
                      newPetSpecies === "Cat" ? "#1d4ed8" : theme.textSecondary,
                    fontWeight: newPetSpecies === "Cat" ? "700" : "500",
                  },
                ]}
              >
                Cat
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              onPress={() => setNewPetSpecies("Dog")}
              style={[
                styles.speciesBtn,
                newPetSpecies === "Dog" && [
                  styles.speciesBtnActive,
                  { backgroundColor: "#fef3c7", borderColor: "#f59e0b" },
                ],
                newPetSpecies !== "Dog" && { borderColor: theme.border },
              ]}
            >
              <Text style={styles.speciesEmoji}>🐶</Text>
              <Text
                style={[
                  styles.speciesLabel,
                  {
                    color:
                      newPetSpecies === "Dog" ? "#b45309" : theme.textSecondary,
                    fontWeight: newPetSpecies === "Dog" ? "700" : "500",
                  },
                ]}
              >
                Dog
              </Text>
            </TouchableOpacity>
          </View>

          <Button
            title={addingPet ? "Adding..." : "✓ Add Pet"}
            onPress={handleAddPet}
            disabled={addingPet || !newPetName.trim()}
            loading={addingPet}
            style={{ marginTop: 16 }}
          />
        </Card>
      )}

      {/* Pet List */}
      {pets.length === 0 && !showAddForm ? (
        <Card style={styles.emptyCard}>
          <Text style={styles.emptyEmoji}>🐾</Text>
          <Text style={[styles.emptyTitle, { color: theme.text }]}>
            No pets yet
          </Text>
          <Text style={[styles.emptyText, { color: theme.textSecondary }]}>
            Add your first pet to start using AI health tools
          </Text>
        </Card>
      ) : (
        pets.map((pet) => {
          const petHistory = history.filter((h) => h.pet_id === pet.id);
          const healthStatus = getHealthStatus(petHistory);
          return (
            <TouchableOpacity
              key={pet.id}
              onPress={() =>
                navigation.navigate("PetDetail", {
                  petId: pet.id,
                  petName: pet.name,
                  petSpecies: pet.species,
                  petBreed: pet.breed,
                  petAvatar: pet.avatar_url || null,
                })
              }
              activeOpacity={0.8}
              style={[
                { position: "relative" },
                menuPetId === pet.id && { zIndex: 100, elevation: 10 }
              ]}
            >
              <Card
                style={[
                  styles.petCard,
                  menuPetId === pet.id && { zIndex: 100, elevation: 10 }
                ]}
              >
                <View style={styles.petLeft}>
                  <PetAvatar pet={pet} size={44} style={pet.avatar_url ? null : styles.petEmoji} />
                  <View style={styles.petInfo}>
                    <View style={styles.petNameRow}>
                      <Text style={[styles.petName, { color: theme.text }]}>
                        {pet.name}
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
                    <Text
                      style={[
                        styles.petSpecies,
                        { color: theme.textSecondary },
                      ]}
                    >
                      {pet.species || "Pet"}
                      {pet.breed ? ` · ${pet.breed}` : ""}
                    </Text>
                    {petHistory.length > 0 && (
                      <Text
                        style={[
                          styles.petScans,
                          { color: theme.primary },
                        ]}
                      >
                        {petHistory.length} AI scan
                        {petHistory.length !== 1 ? "s" : ""}
                      </Text>
                    )}
                  </View>
                </View>
                <View style={styles.petRight}>
                  <TouchableOpacity
                    onPress={(e) => {
                      e.stopPropagation();
                      showPetMenu(pet);
                    }}
                    hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
                    style={styles.menuBtn}
                  >
                    <Text style={[styles.menuDots, { color: theme.textSecondary }]}>⋮</Text>
                  </TouchableOpacity>
                </View>
                {menuPetId === pet.id && (
                  <>
                    <TouchableOpacity
                      style={styles.menuOverlay}
                      activeOpacity={1}
                      onPress={() => setMenuPetId(null)}
                    />
                    <View style={[styles.menuDropdown, { backgroundColor: theme.card, borderColor: theme.border }]}>
                      <TouchableOpacity
                        style={styles.menuItem}
                        onPress={() => handleEditPet(pet)}
                      >
                        <Text style={[styles.menuItemText, { color: theme.text }]}>Edit</Text>
                      </TouchableOpacity>
                      <View style={[styles.menuDivider, { backgroundColor: theme.border }]} />
                      <TouchableOpacity
                        style={styles.menuItem}
                        onPress={() => handleDeletePet(pet)}
                      >
                        <Text style={[styles.menuItemText, { color: "#ef4444" }]}>Remove</Text>
                      </TouchableOpacity>
                    </View>
                  </>
                )}
              </Card>
            </TouchableOpacity>
          );
        })
      )}
      {/* Edit Name Modal */}
      {editingPet && (
        <Modal
          transparent
          animationType="fade"
          visible={!!editingPet}
          onRequestClose={closeEdit}
        >
          <TouchableOpacity
            style={styles.modalOverlay}
            activeOpacity={1}
            onPress={closeEdit}
          >
            <View
              style={[styles.modalContent, { backgroundColor: theme.card }]}
              onStartShouldSetResponder={() => true}
            >
              <Text style={[styles.modalTitle, { color: theme.text }]}>
                ✏️ Edit Pet Details
              </Text>

              <TouchableOpacity
                onPress={() => choosePhoto((asset) => asset && setEditPhoto(asset))}
                style={[styles.photoRow, { borderColor: theme.border, marginTop: 0, marginBottom: 12 }]}
                activeOpacity={0.8}
              >
                <PetAvatar pet={editingPet} uri={editPhoto?.uri} size={48} />
                <Text style={[styles.photoText, { color: theme.primary }]}>
                  {editPhoto || editingPet.avatar_url ? "Change photo" : "Add a photo"}
                </Text>
              </TouchableOpacity>

              <Text style={[styles.formLabel, { color: theme.text, marginBottom: 6 }]}>
                Pet Name
              </Text>
              <TextInput
                style={[
                  styles.input,
                  {
                    color: theme.text,
                    borderColor: theme.border,
                    backgroundColor: theme.surface || theme.background,
                    marginBottom: 12,
                  },
                ]}
                value={editName}
                onChangeText={setEditName}
                placeholder="New name"
                placeholderTextColor={theme.textSecondary}
                autoFocus
              />

              <Text style={[styles.formLabel, { color: theme.text, marginBottom: 6 }]}>
                Breed
              </Text>
              <TextInput
                style={[
                  styles.input,
                  {
                    color: theme.text,
                    borderColor: theme.border,
                    backgroundColor: theme.surface || theme.background,
                  },
                ]}
                value={editBreed}
                onChangeText={setEditBreed}
                placeholder="Breed"
                placeholderTextColor={theme.textSecondary}
              />

              <Text style={[styles.formLabel, { color: theme.text, marginTop: 12 }]}>
                Species
              </Text>
              <View style={styles.speciesRow}>
                {["Cat", "Dog"].map((sp) => (
                  <TouchableOpacity
                    key={sp}
                    onPress={() => setEditSpecies(sp)}
                    style={[
                      styles.speciesBtn,
                      { paddingVertical: 8 },
                      editSpecies === sp
                        ? sp === "Cat"
                          ? { backgroundColor: "#dbeafe", borderColor: "#3b82f6" }
                          : { backgroundColor: "#fef3c7", borderColor: "#f59e0b" }
                        : { borderColor: theme.border },
                    ]}
                  >
                    <Text style={styles.speciesEmoji}>{sp === "Cat" ? "🐱" : "🐶"}</Text>
                    <Text
                      style={[
                        styles.speciesLabel,
                        {
                          color:
                            editSpecies === sp
                              ? sp === "Cat" ? "#1d4ed8" : "#b45309"
                              : theme.textSecondary,
                          fontWeight: editSpecies === sp ? "700" : "500",
                        },
                      ]}
                    >
                      {sp}
                    </Text>
                  </TouchableOpacity>
                ))}
              </View>

              <View style={styles.modalBtnRow}>
                <Button
                  title="Cancel"
                  onPress={closeEdit}
                  variant="secondary"
                  size="sm"
                  disabled={savingEdit}
                  style={{ flex: 1 }}
                />
                <Button
                  title="Save"
                  onPress={handleRenamePet}
                  disabled={!editName.trim()}
                  loading={savingEdit}
                  size="sm"
                  style={{ flex: 1 }}
                />
              </View>
            </View>
          </TouchableOpacity>
        </Modal>
      )}
      </>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { padding: 20, paddingTop: 60, paddingBottom: 40 },
  back: { fontSize: 15, fontWeight: "600", marginBottom: 12 },
  title: { fontSize: 24, fontWeight: "800", marginBottom: 6 },
  subtitle: { fontSize: 13, lineHeight: 20, marginBottom: 20 },

  // First-load spinner
  loadingContainer: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 60,
    gap: 14,
  },
  loadingText: { fontSize: 13, fontWeight: "600" },

  // Stats
  statsRow: { flexDirection: "row", gap: 10, marginBottom: 24 },
  statCard: { flex: 1, alignItems: "center", paddingVertical: 16 },
  emoji: { fontSize: 22, marginBottom: 4 },
  statNum: { fontSize: 20, fontWeight: "800" },
  statLabel: { fontSize: 11, marginTop: 2 },

  // Quick tools
  toolsRow: { flexDirection: "row", gap: 10, marginTop: -12, marginBottom: 20 },
  toolCard: { alignItems: "center", paddingVertical: 12 },
  toolEmoji: { fontSize: 22, marginBottom: 4 },
  toolLabel: { fontSize: 12, fontWeight: "700" },
  errorCard: { borderWidth: 1.5, marginBottom: 12 },
  errorText: { fontSize: 13, fontWeight: "600", textAlign: "center" },

  // Photo picker
  photoRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    marginTop: 12,
    padding: 10,
    borderWidth: 1.5,
    borderStyle: "dashed",
    borderRadius: 12,
  },
  photoText: { fontSize: 14, fontWeight: "600" },

  // Section header
  sectionRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: 12,
  },
  sectionTitle: { fontSize: 17, fontWeight: "700" },
  addBtn: {
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderRadius: 20,
  },
  addBtnText: { color: "#fff", fontSize: 13, fontWeight: "700" },

  // Add form
  addFormCard: { marginBottom: 12 },
  formLabel: { fontSize: 13, fontWeight: "600", marginBottom: 6 },
  input: {
    borderWidth: 1.5,
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 10,
    fontSize: 15,
  },
  speciesRow: { flexDirection: "row", gap: 10 },
  speciesBtn: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 12,
    borderRadius: 12,
    borderWidth: 2,
    gap: 6,
  },
  speciesBtnActive: {},
  speciesEmoji: { fontSize: 20 },
  speciesLabel: { fontSize: 14 },

  // Empty state
  emptyCard: { alignItems: "center", padding: 30 },
  emptyEmoji: { fontSize: 48, marginBottom: 8 },
  emptyTitle: { fontSize: 16, fontWeight: "700", marginBottom: 4 },
  emptyText: { fontSize: 13, textAlign: "center" },

  // Pet cards
  petCard: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 4,
  },
  petLeft: { flexDirection: "row", alignItems: "center", flex: 1, gap: 12 },
  petEmoji: { fontSize: 36 },
  petInfo: { flex: 1 },
  petNameRow: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 8,
  },
  petName: { fontSize: 16, fontWeight: "700" },
  healthBadge: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 20,
    gap: 3,
  },
  healthBadgeEmoji: { fontSize: 8 },
  healthBadgeText: { fontSize: 10, fontWeight: "700" },
  petSpecies: { fontSize: 12, marginTop: 2 },
  petScans: { fontSize: 11, fontWeight: "600", marginTop: 2 },
  petRight: { alignItems: "center" },
  menuBtn: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: "center",
    justifyContent: "center",
  },
  menuDots: { fontSize: 22, fontWeight: "900", lineHeight: 24 },
  menuDropdown: {
    position: "absolute",
    right: 16,
    top: 50,
    borderRadius: 12,
    borderWidth: 1,
    elevation: 8,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.15,
    shadowRadius: 8,
    zIndex: 200,
    minWidth: 80,
  },
  menuOverlay: {
    position: "absolute",
    top: -1000,
    bottom: -1000,
    left: -1000,
    right: -1000,
    zIndex: 199,
  },
  menuItem: {
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  menuItemText: { fontSize: 14, fontWeight: "600" },
  menuDivider: { height: 1 },

  // Edit modal
  modalOverlay: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.5)",
    justifyContent: "center",
    alignItems: "center",
    padding: 30,
  },
  modalContent: {
    width: "100%",
    borderRadius: 20,
    padding: 24,
  },
  modalTitle: { fontSize: 18, fontWeight: "800", marginBottom: 16 },
  modalBtnRow: { flexDirection: "row", gap: 10, marginTop: 16 },
});
