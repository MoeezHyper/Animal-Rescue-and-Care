import React, { useEffect, useRef, useState } from "react";
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  TouchableOpacity,
  Image,
  Alert,
  ActivityIndicator,
} from "react-native";
import { useTheme } from "../../context/ThemeContext";
import { aiApi } from "../../api/index";
import { Card } from "../../components/Card";
import { Button } from "../../components/Button";
import { PetPicker } from "../../components/PetPicker";
import { invalidatePetsCache, invalidateAICache } from "../../utils/petHealthCache";
import {
  pickImageAsset,
  imageFilePart,
  describeAiError,
  extractPrediction,
  toFraction,
} from "./aiHelpers";

// A runner-up this strong usually means the photo shows traits of both breeds.
const MIXED_RUNNER_UP_THRESHOLD = 0.25;

export default function BreedDetectionScreen({ navigation, route }) {
  const { theme } = useTheme();
  const petType = route?.params?.petType || "cat";
  const routePetId = route?.params?.petId || null;
  const [selectedPetId, setSelectedPetId] = useState("");
  const petId = routePetId || selectedPetId || null;
  const petLabel = petType === "dog" ? "Dog" : "Cat";
  const petEmoji = petType === "dog" ? "🐶" : "🐱";
  const [imageAsset, setImageAsset] = useState(null);
  const imageUri = imageAsset?.uri || null;
  const [result, setResult] = useState(null);
  const [loading, setLoading] = useState(false);
  const [errorNote, setErrorNote] = useState(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const pickImage = async (fromCamera = false) => {
    const asset = await pickImageAsset(fromCamera);
    if (asset && mountedRef.current) {
      setImageAsset(asset);
      setResult(null);
      setErrorNote(null);
    }
  };

  const analyze = async () => {
    if (!imageUri) {
      return Alert.alert(
        "No Image",
        `Please select or capture a ${petLabel.toLowerCase()} photo first.`
      );
    }
    if (loading) return;
    setResult(null);
    setErrorNote(null);
    setLoading(true);
    try {
      const formData = new FormData();
      formData.append("image", imageFilePart(imageAsset, "pet"));
      if (petId) formData.append("pet_id", petId);

      const apiFn =
        petType === "cat" ? aiApi.detectCatBreed : aiApi.detectDogBreed;
      const response = await apiFn(formData);
      const data = extractPrediction(response.data);
      if (!data?.breed) {
        throw new Error("The AI service returned an unexpected response.");
      }
      // New scan saved, and the backend copies the breed onto the pet record —
      // drop both caches so Dashboard / Pet Detail / Nutrition pick it up.
      await Promise.all([invalidatePetsCache(), invalidateAICache(petId)]);
      if (!mountedRef.current) return;
      setResult(data);
    } catch (err) {
      if (!mountedRef.current) return;
      const info = describeAiError(err, petLabel);
      if (info.code === "species_mismatch") {
        info.message = `${info.message} You can go back and pick the other pet type.`;
      }
      if (info.inline) setErrorNote(info);
      Alert.alert(info.title, info.message);
    } finally {
      if (mountedRef.current) setLoading(false);
    }
  };

  const CONFIDENCE_COLORS = {
    high: "#22c55e",
    medium: "#eab308",
    low: "#ef4444",
  };

  // Confidences may arrive as 0–1 (model output) or 0–100; normalise first.
  const getConfColor = (conf) => {
    const val = toFraction(conf);
    if (val >= 0.8) return CONFIDENCE_COLORS.high;
    if (val >= 0.6) return CONFIDENCE_COLORS.medium;
    return CONFIDENCE_COLORS.low;
  };

  const getConfLabel = (conf) => {
    const val = toFraction(conf) * 100;
    if (val >= 80) return "High";
    if (val >= 60) return "Medium";
    return "Low";
  };

  const pct = (conf) => `${(toFraction(conf) * 100).toFixed(1)}%`;
  const barWidth = (conf) => `${(toFraction(conf) * 100).toFixed(0)}%`;

  // Newer AI responses send `top_predictions`, older ones `top_breeds`.
  const rawTop = Array.isArray(result?.top_predictions)
    ? result.top_predictions
    : Array.isArray(result?.top_breeds)
    ? result.top_breeds
    : [];
  const topMatches = rawTop.filter((b) => b && b.breed);
  const runnerUp = topMatches[1];
  const isMixed =
    typeof result?.is_mixed === "boolean"
      ? result.is_mixed
      : !!runnerUp && toFraction(runnerUp.confidence) >= MIXED_RUNNER_UP_THRESHOLD;
  const mixLabel = isMixed
    ? topMatches.length > 1
      ? `${topMatches[0].breed} × ${topMatches[1].breed}`
      : null
    : null;

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: theme.background }}
      contentContainerStyle={styles.container}
    >
      {/* Header */}
      <View style={styles.header}>
        <TouchableOpacity onPress={() => navigation.goBack()}>
          <Text style={[styles.backText, { color: theme.primary }]}>
            ← Back
          </Text>
        </TouchableOpacity>
        <Text style={[styles.title, { color: theme.text }]}>
          🐾 {petLabel} Breed Detection
        </Text>
        <Text style={[styles.subtitle, { color: theme.textSecondary }]}>
          Upload or capture your {petLabel.toLowerCase()}'s photo for AI breed
          identification
        </Text>
      </View>

      {!routePetId && (
        <PetPicker
          label="Save result to (optional)"
          optional
          noneLabel="Don't link a pet"
          species={petType}
          value={selectedPetId}
          onChange={setSelectedPetId}
        />
      )}

      {/* Image Preview */}
      {imageUri ? (
        <Card style={styles.imageCard}>
          <Image
            source={{ uri: imageUri }}
            style={styles.previewImage}
            resizeMode="cover"
          />
        </Card>
      ) : (
        <Card style={styles.placeholderCard}>
          <Text style={styles.placeholderEmoji}>{petEmoji}</Text>
          <Text
            style={[styles.placeholderText, { color: theme.textSecondary }]}
          >
            No image selected
          </Text>
        </Card>
      )}

      {/* Buttons */}
      <View style={styles.buttonRow}>
        <Button
          title="📷 Camera"
          onPress={() => pickImage(true)}
          disabled={loading}
          variant="secondary"
          style={{ flex: 1 }}
        />
        <Button
          title="🖼️ Gallery"
          onPress={() => pickImage(false)}
          disabled={loading}
          variant="secondary"
          style={{ flex: 1 }}
        />
      </View>
      <Button
        title={`🔍 Identify ${petLabel} Breed`}
        onPress={analyze}
        disabled={!imageUri}
        loading={loading}
        size="lg"
        style={{ marginBottom: 16 }}
      />

      {/* Loading */}
      {loading && (
        <Card style={styles.loadingCard}>
          <ActivityIndicator size="large" color={theme.primary} />
          <Text style={[styles.loadingText, { color: theme.textSecondary }]}>
            Identifying {petLabel.toLowerCase()} breed...
          </Text>
        </Card>
      )}

      {errorNote && !loading && (
        <Card style={[styles.noteCard, { backgroundColor: "#fff3cd", borderColor: "#f59e0b" }]}>
          <Text style={styles.noteTitle}>⚠️ {errorNote.title}</Text>
          <Text style={styles.noteBody}>{errorNote.message}</Text>
        </Card>
      )}

      {/* Result */}
      {result && !result.error && (
        <Card
          style={[
            styles.resultCard,
            {
              borderColor: getConfColor(result.confidence),
              borderWidth: 2,
            },
          ]}
        >
          {/* Breed Name */}
          <View style={styles.resultHeader}>
            <Text style={[styles.breedName, { color: theme.text }]}>
              {petEmoji} {result.breed}
            </Text>
            <View
              style={[
                styles.speciesBadge,
                {
                  backgroundColor: getConfColor(result.confidence),
                },
              ]}
            >
              <Text
                style={[
                  styles.speciesBadgeText,
                  {
                    color: "#ffffff",
                  },
                ]}
              >
                {getConfLabel(result.confidence)}
              </Text>
            </View>
          </View>

          {isMixed && (
            <View style={[styles.mixedBox, { backgroundColor: theme.primaryLight, borderColor: theme.border }]}>
              <Text style={[styles.mixedTitle, { color: theme.text }]}>
                🧬 Possibly a mixed breed
              </Text>
              <Text style={[styles.mixedText, { color: theme.textSecondary }]}>
                {mixLabel
                  ? `Shows traits of ${mixLabel}. A DNA test or vet can confirm.`
                  : "Traits of more than one breed were detected. A DNA test or vet can confirm."}
              </Text>
            </View>
          )}

          {/* Confidence */}
          <View style={styles.confRow}>
            <Text
              style={[styles.confLabel, { color: theme.textSecondary }]}
            >
              Confidence
            </Text>
            <View style={styles.confBarContainer}>
              <View
                style={[
                  styles.confBarTrack,
                  { backgroundColor: theme.border || "#e2e8f0" },
                ]}
              >
                <View
                  style={[
                    styles.confBarFill,
                    {
                      width: barWidth(result.confidence),
                      backgroundColor: getConfColor(result.confidence),
                    },
                  ]}
                />
              </View>
              <Text
                style={[
                  styles.confValue,
                  { color: getConfColor(result.confidence) },
                ]}
              >
                {pct(result.confidence)}
              </Text>
            </View>
          </View>

          {/* Top Breeds */}
          {topMatches.length > 1 && (
            <View style={styles.topBreedsSection}>
              <Text style={[styles.topBreedsTitle, { color: theme.text }]}>
                Top Breed Matches
              </Text>
              {topMatches.map((b, i) => (
                <View
                  key={i}
                  style={[
                    styles.breedRow,
                    { borderBottomColor: theme.border || "#e2e8f0" },
                  ]}
                >
                  <View style={styles.breedRank}>
                    <Text
                      style={[
                        styles.rankNumber,
                        {
                          color:
                            i === 0
                              ? getConfColor(b.confidence)
                              : theme.textSecondary,
                        },
                      ]}
                    >
                      #{i + 1}
                    </Text>
                  </View>
                  <View style={styles.breedInfo}>
                    <Text style={[styles.breedLabel, { color: theme.text }]}>
                      {b.breed}
                    </Text>
                    <View style={styles.breedBarContainer}>
                      <View
                        style={[
                          styles.breedBarTrack,
                          { backgroundColor: theme.border || "#e2e8f0" },
                        ]}
                      >
                        <View
                          style={[
                            styles.breedBarFill,
                            {
                              width: barWidth(b.confidence),
                              backgroundColor: getConfColor(b.confidence),
                            },
                          ]}
                        />
                      </View>
                    </View>
                  </View>
                  <Text
                    style={[
                      styles.breedConf,
                      { color: getConfColor(b.confidence) },
                    ]}
                  >
                    {pct(b.confidence)}
                  </Text>
                </View>
              ))}
            </View>
          )}

          {petId && (
            <Text style={[styles.savedNote, { color: theme.textSecondary }]}>
              ✓ Saved to your pet's profile and health history
            </Text>
          )}
        </Card>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { padding: 20, paddingTop: 60, paddingBottom: 40 },
  header: { marginBottom: 20 },
  backText: { fontSize: 15, fontWeight: "600", marginBottom: 10 },
  title: { fontSize: 24, fontWeight: "800", marginBottom: 6 },
  subtitle: { fontSize: 13, lineHeight: 20 },

  // Image
  imageCard: { padding: 0, overflow: "hidden", marginBottom: 16 },
  previewImage: { width: "100%", height: 220, borderRadius: 16 },
  placeholderCard: {
    alignItems: "center",
    paddingVertical: 50,
    marginBottom: 16,
  },
  placeholderEmoji: { fontSize: 56, marginBottom: 8 },
  placeholderText: { fontSize: 14 },
  buttonRow: { flexDirection: "row", gap: 10, marginBottom: 10 },
  loadingCard: { alignItems: "center", paddingVertical: 30, marginBottom: 16 },
  loadingText: { marginTop: 12, fontSize: 14 },

  // Result
  resultCard: { marginBottom: 16, borderRadius: 16 },
  resultHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: 12,
  },
  breedName: { fontSize: 22, fontWeight: "900", flex: 1 },
  speciesBadge: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 20,
    marginLeft: 8,
  },
  speciesBadgeText: { fontSize: 11, fontWeight: "700" },

  // Mixed breed
  mixedBox: { borderWidth: 1, borderRadius: 12, padding: 12, marginBottom: 14 },
  mixedTitle: { fontSize: 14, fontWeight: "800", marginBottom: 4 },
  mixedText: { fontSize: 12, lineHeight: 18 },
  savedNote: { fontSize: 12, marginTop: 12, textAlign: "center" },
  noteCard: { borderWidth: 2, borderRadius: 12, padding: 14, marginBottom: 16 },
  noteTitle: { fontSize: 14, fontWeight: "800", color: "#92400e", marginBottom: 4 },
  noteBody: { fontSize: 13, color: "#78350f", lineHeight: 19 },

  // Confidence bar
  confRow: { marginBottom: 16 },
  confLabel: { fontSize: 12, fontWeight: "600", marginBottom: 6 },
  confBarContainer: { flexDirection: "row", alignItems: "center", gap: 10 },
  confBarTrack: {
    flex: 1,
    height: 10,
    borderRadius: 5,
    overflow: "hidden",
  },
  confBarFill: { height: "100%", borderRadius: 5 },
  confValue: {
    fontSize: 14,
    fontWeight: "800",
    width: 50,
    textAlign: "right",
  },

  // Top breeds
  topBreedsSection: { marginTop: 4 },
  topBreedsTitle: { fontSize: 14, fontWeight: "700", marginBottom: 12 },
  breedRow: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: 10,
    borderBottomWidth: 1,
    gap: 10,
  },
  breedRank: { width: 28 },
  rankNumber: { fontSize: 13, fontWeight: "700" },
  breedInfo: { flex: 1 },
  breedLabel: { fontSize: 13, fontWeight: "600", marginBottom: 4 },
  breedBarContainer: {},
  breedBarTrack: {
    height: 6,
    borderRadius: 3,
    overflow: "hidden",
  },
  breedBarFill: { height: "100%", borderRadius: 3 },
  breedConf: {
    fontSize: 13,
    fontWeight: "700",
    width: 46,
    textAlign: "right",
  },
});
