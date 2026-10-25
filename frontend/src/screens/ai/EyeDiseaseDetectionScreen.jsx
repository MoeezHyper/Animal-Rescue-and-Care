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
import { invalidateAICache } from "../../utils/petHealthCache";
import {
  pickImageAsset,
  imageFilePart,
  describeAiError,
  extractPrediction,
  toPercent,
  toFraction,
} from "./aiHelpers";

const SEVERITY_COLORS = {
  normal: "#22c55e",
  mild: "#eab308",
  moderate: "#f97316",
  severe: "#ef4444",
};

export default function EyeDiseaseDetectionScreen({ navigation, route }) {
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
    if (!imageUri)
      return Alert.alert(
        "No Image",
        `Please select or capture a ${petLabel.toLowerCase()} eye image first.`,
      );
    if (loading) return;
    setResult(null);
    setErrorNote(null);
    setLoading(true);
    try {
      const formData = new FormData();
      formData.append("image", imageFilePart(imageAsset, "eye"));
      if (petId) formData.append("pet_id", petId);
      const response =
        petType === "cat"
          ? await aiApi.detectCatEyeDisease(formData)
          : await aiApi.detectDogEyeDisease(formData);
      const prediction = extractPrediction(response.data);
      if (!prediction?.disease) {
        throw new Error("The AI service returned an unexpected response.");
      }
      if (!mountedRef.current) return;
      setResult(prediction);
      // New scan saved — drop cached history so dashboards show it.
      invalidateAICache(petId);
    } catch (err) {
      if (!mountedRef.current) return;
      const info = describeAiError(err, `${petLabel} eye`);
      if (info.inline) setErrorNote(info);
      Alert.alert(info.title, info.message);
    } finally {
      if (mountedRef.current) setLoading(false);
    }
  };

  const getConfLevel = (conf) => {
    if (conf == null) return { label: "", color: "#64748b" };
    const val = conf <= 1.0 ? conf * 100 : conf;
    if (val >= 80) return { label: "High", color: "#22c55e" };
    if (val >= 60) return { label: "Medium", color: "#eab308" };
    return { label: "Low", color: "#ef4444" };
  };

  const detectedDisease = String(result?.disease || "").trim();
  const isHealthy = detectedDisease.toLowerCase() === "healthy";
  const normalizedDisease = detectedDisease
    .toLowerCase()
    .replace(/_/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  const DEFAULT_PRECAUTIONS = [
    "Keep the eye area clean using sterile saline only.",
    "Prevent rubbing or scratching (use an e-collar if possible).",
    "Avoid dust, smoke, and bright sunlight exposure.",
    "Do not use human eye drops or leftover medicines.",
  ];

  const DISEASE_PRECAUTIONS = {
    cataracts: [
      "Keep furniture layout unchanged to avoid collisions from low vision.",
      "Use gentle lighting at night and guide your pet around stairs.",
      "Prevent rough play until a vet checks vision changes.",
      "Avoid any over-the-counter eye drops unless prescribed.",
    ],
    cataract: [
      "Keep furniture layout unchanged to avoid collisions from low vision.",
      "Use gentle lighting at night and guide your pet around stairs.",
      "Prevent rough play until a vet checks vision changes.",
      "Avoid any over-the-counter eye drops unless prescribed.",
    ],
    conjunctivitis: [
      "Gently clean discharge with sterile gauze and saline.",
      "Wash hands before and after touching the eye area.",
      "Do not let your pet share towels or bedding with others.",
      "Use an e-collar if your pet keeps pawing the eye.",
    ],
    "corneal ulcer": [
      "Treat as urgent and prevent all rubbing immediately.",
      "Keep your pet calm and avoid outdoor dust or wind.",
      "Use only sterile saline for cleaning; do not patch the eye.",
      "Do not apply steroid or human eye medications.",
    ],
    glaucoma: [
      "Keep your pet in a dim, quiet room to reduce discomfort.",
      "Avoid pressure on the neck or eye (no tight collars).",
      "Limit activity and prevent jumping or rough play.",
      "Seek emergency vet care as soon as transport is possible.",
    ],
    uveitis: [
      "Keep your pet in low light because bright light can increase pain.",
      "Stop rubbing with an e-collar and limit active play.",
      "Monitor for squinting, cloudiness, or sudden vision changes.",
      "Use only vet-approved eye medications.",
    ],
    "cherry eye": [
      "Prevent rubbing since irritation can worsen gland swelling.",
      "Keep the eye moist with sterile saline until examined.",
      "Avoid dusty environments and rough activity.",
      "Do not try to push the gland back in yourself.",
    ],
    "iris atrophy": [
      "Reduce bright light exposure if your dog appears light-sensitive.",
      "Use gradual transitions between dark and bright areas.",
      "Watch for bumping into objects or hesitation on stairs.",
      "Schedule regular eye checks to monitor progression.",
    ],
  };

  const precautionTips =
    DISEASE_PRECAUTIONS[normalizedDisease] || DEFAULT_PRECAUTIONS;

  const severity = result?.severity ? String(result.severity) : null;
  const severityColor =
    SEVERITY_COLORS[severity?.toLowerCase()] || theme.textSecondary;
  const confidencePct = toPercent(result?.confidence) ?? 0;
  // Every condition the model scored, highest first (zero scores hidden).
  const otherFindings =
    result?.all_diseases && typeof result.all_diseases === "object"
      ? Object.entries(result.all_diseases)
          .map(([name, score]) => [String(name).replace(/_/g, " "), toFraction(score)])
          .filter(([, score]) => score > 0)
          .sort(([, a], [, b]) => b - a)
      : [];

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: theme.background }}
      contentContainerStyle={styles.container}
    >
      <View style={styles.header}>
        <TouchableOpacity onPress={() => navigation.goBack()}>
          <Text style={[styles.backText, { color: theme.primary }]}>
            ← Back
          </Text>
        </TouchableOpacity>
        <Text style={[styles.title, { color: theme.text }]}>
          👁️ {petLabel} Eye Disease Detection
        </Text>
        <Text style={[styles.subtitle, { color: theme.textSecondary }]}>
          Upload or capture your {petLabel.toLowerCase()}'s eye photo for AI
          analysis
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

      {/* Image preview */}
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
          <Text style={styles.placeholderEmoji}>👁️</Text>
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
        title="✨ Analyze Eye"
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
            Scanning for eye diseases...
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
      {result && (
        <Card style={styles.resultCard}>
          <View style={styles.resultHeader}>
            <Text
              style={[
                styles.diseaseLabel,
                { color: isHealthy ? theme.success : theme.error },
              ]}
            >
              {isHealthy ? "" : "⚠️ "}{detectedDisease}
            </Text>
            <View
              style={[
                styles.severityBadge,
                {
                  backgroundColor: getConfLevel(result.confidence).color,
                },
              ]}
            >
              <Text style={styles.severityText}>
                {getConfLevel(result.confidence).label}
              </Text>
            </View>
          </View>
          <Text style={[styles.confidence, { color: theme.textSecondary }]}>
            Confidence: {confidencePct.toFixed(1)}%
            {severity ? "  ·  Severity: " : ""}
            {severity ? (
              <Text style={{ color: severityColor, fontWeight: "800" }}>{severity}</Text>
            ) : null}
          </Text>

          {result.recommendation ? (
            <Text style={[styles.recommendation, { color: theme.text }]}>
              💡 {result.recommendation}
            </Text>
          ) : null}

          {!isHealthy && (
            <View style={[styles.alertBox, { backgroundColor: "#fee2e2" }]}>
              <Text style={styles.alertTitle}>
                Please contact a vet as soon as possible.
              </Text>
              <Text style={styles.alertSubtitle}>
                If a vet is not available right now, follow these precautions:
              </Text>
              {precautionTips.map((tip) => (
                <Text key={tip} style={styles.alertBullet}>
                  • {tip}
                </Text>
              ))}
            </View>
          )}

          {otherFindings.length > 1 && (
            <View style={{ marginTop: 14 }}>
              <Text style={[styles.chartTitle, { color: theme.text }]}>
                Detection Scores
              </Text>
              {otherFindings.map(([name, score]) => (
                <View key={name} style={styles.barRow}>
                  <Text
                    style={[styles.barLabel, { color: theme.textSecondary }]}
                    numberOfLines={1}
                  >
                    {name}
                  </Text>
                  <View style={[styles.barTrack, { backgroundColor: theme.border }]}>
                    <View
                      style={[
                        styles.barFill,
                        {
                          width: `${(score * 100).toFixed(0)}%`,
                          backgroundColor:
                            name.toLowerCase() === "healthy" ? theme.success : theme.error,
                        },
                      ]}
                    />
                  </View>
                  <Text style={[styles.barPct, { color: theme.textSecondary }]}>
                    {(score * 100).toFixed(0)}%
                  </Text>
                </View>
              ))}
            </View>
          )}

          <Text style={[styles.disclaimer, { color: theme.textSecondary }]}>
            AI screening only — not a diagnosis. Please confirm with a veterinarian.
          </Text>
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
  resultCard: { marginBottom: 16 },
  resultHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: 8,
  },
  diseaseLabel: { fontSize: 20, fontWeight: "800", flex: 1, marginRight: 8 },
  recommendation: {
    fontSize: 13,
    lineHeight: 19,
    marginBottom: 12,
    padding: 12,
    backgroundColor: "rgba(0,0,0,0.04)",
    borderRadius: 10,
  },
  noteCard: { borderWidth: 2, borderRadius: 12, padding: 14, marginBottom: 16 },
  noteTitle: { fontSize: 14, fontWeight: "800", color: "#92400e", marginBottom: 4 },
  noteBody: { fontSize: 13, color: "#78350f", lineHeight: 19 },
  disclaimer: { fontSize: 11, marginTop: 12, fontStyle: "italic", textAlign: "center" },
  severityBadge: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 20,
  },
  severityText: { color: "#fff", fontSize: 11, fontWeight: "700" },
  confidence: { fontSize: 13, marginBottom: 12 },
  alertBox: { padding: 12, borderRadius: 10, marginTop: 4 },
  alertTitle: {
    fontSize: 14,
    fontWeight: "800",
    color: "#991b1b",
    marginBottom: 6,
  },
  alertSubtitle: {
    fontSize: 12,
    color: "#7f1d1d",
    marginBottom: 6,
    lineHeight: 18,
  },
  alertBullet: {
    fontSize: 12,
    color: "#7f1d1d",
    lineHeight: 18,
    marginBottom: 2,
  },
  chartTitle: { fontSize: 14, fontWeight: "700", marginBottom: 12 },
  barRow: {
    flexDirection: "row",
    alignItems: "center",
    marginBottom: 8,
    gap: 8,
  },
  barLabel: { width: 90, fontSize: 11 },
  barTrack: { flex: 1, height: 8, borderRadius: 4, overflow: "hidden" },
  barFill: { height: "100%", borderRadius: 4 },
  barPct: { width: 36, textAlign: "right", fontSize: 11 },
});
