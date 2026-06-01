import React, { useState } from "react";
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
import * as ImagePicker from "expo-image-picker";
import { useTheme } from "../../context/ThemeContext";
import { aiApi } from "../../api/index";
import { Card } from "../../components/Card";
import { Button } from "../../components/Button";

export default function EyeDiseaseDetectionScreen({ navigation, route }) {
  const { theme } = useTheme();
  const petType = route?.params?.petType || "cat";
  const petId = route?.params?.petId || null;
  const petLabel = petType === "dog" ? "Dog" : "Cat";
  const petEmoji = petType === "dog" ? "🐶" : "🐱";
  const [imageUri, setImageUri] = useState(null);
  const [result, setResult] = useState(null);
  const [loading, setLoading] = useState(false);

  const pickImage = async (fromCamera = false) => {
    const perm = fromCamera
      ? await ImagePicker.requestCameraPermissionsAsync()
      : await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!perm.granted) return Alert.alert("Permission Required");

    const res = fromCamera
      ? await ImagePicker.launchCameraAsync({ quality: 0.85 })
      : await ImagePicker.launchImageLibraryAsync({
          mediaTypes: ImagePicker.MediaTypeOptions.Images,
          quality: 0.85,
        });

    if (!res.canceled && res.assets?.[0]) {
      setImageUri(res.assets[0].uri);
      setResult(null);
    }
  };

  const analyze = async () => {
    if (!imageUri)
      return Alert.alert(
        "No Image",
        `Please select or capture a ${petLabel.toLowerCase()} eye image first.`,
      );
    setResult(null);
    setLoading(true);
    try {
      const formData = new FormData();
      formData.append("image", {
        uri: imageUri,
        type: "image/jpeg",
        name: "eye.jpg",
      });
      if (petId) formData.append("pet_id", petId);
      const response =
        petType === "cat"
          ? await aiApi.detectCatEyeDisease(formData)
          : await aiApi.detectDogEyeDisease(formData);
      setResult(response.data.prediction?.result || response.data);
    } catch (err) {
      const errData = err?.response?.data;
      if (errData?.error === "image_mismatch") {
        Alert.alert(
          "Invalid Image",
          errData.message ||
            `Please upload a valid ${petLabel.toLowerCase()} eye photo.`,
        );
      } else {
        Alert.alert("Error", err.message);
      }
    } finally {
      setLoading(false);
    }
  };

  const getConfLevel = (conf) => {
    if (conf == null) return { label: "", color: "#64748b" };
    const val = conf <= 1.0 ? conf * 100 : conf;
    if (val >= 80) return { label: "High", color: "#22c55e" };
    if (val >= 60) return { label: "Medium", color: "#eab308" };
    return { label: "Low", color: "#ef4444" };
  };

  const detectedDisease = (result?.disease || "").trim();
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
          variant="secondary"
          style={{ flex: 1 }}
        />
        <Button
          title="🖼️ Gallery"
          onPress={() => pickImage(false)}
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
            Confidence: {(result.confidence * 100).toFixed(1)}%
          </Text>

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
  diseaseLabel: { fontSize: 20, fontWeight: "800" },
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
