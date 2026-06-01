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
import { invalidatePetsCache } from "../../utils/petHealthCache";

export default function BreedDetectionScreen({ navigation, route }) {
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
    if (!imageUri) {
      return Alert.alert(
        "No Image",
        `Please select or capture a ${petLabel.toLowerCase()} photo first.`
      );
    }
    setResult(null);
    setLoading(true);
    try {
      const formData = new FormData();
      formData.append("image", {
        uri: imageUri,
        type: "image/jpeg",
        name: "pet.jpg",
      });
      if (petId) formData.append("pet_id", petId);

      const apiFn =
        petType === "cat" ? aiApi.detectCatBreed : aiApi.detectDogBreed;
      const response = await apiFn(formData);
      const data = response.data?.prediction?.result || response.data;
      setResult(data);
      // Breed was saved to the pet record on the backend — invalidate the
      // frontend pets cache so Dashboard & Nutrition screens pick it up.
      if (data?.breed) {
        await invalidatePetsCache();
      }
    } catch (err) {
      const msg = err?.message || "Something went wrong";
      if (
        msg.includes("species_mismatch") ||
        msg.includes("appears to be a")
      ) {
        Alert.alert(
          "Wrong Pet Type",
          `This image doesn't appear to be a ${petLabel.toLowerCase()}. Please upload a ${petLabel.toLowerCase()} photo or go back and select the correct pet type.`
        );
      } else if (
        msg.includes("low_confidence") ||
        msg.includes("too low")
      ) {
        Alert.alert(
          "Low Confidence",
          "Breed detection confidence is below 50%. Please upload a clearer photo of your pet."
        );
      } else if (
        msg.includes("no_detection") ||
        msg.includes("Could not detect")
      ) {
        Alert.alert(
          "No Breed Detected",
          "Could not detect any pet breed in this image. Please upload a clear photo of your pet."
        );
      } else {
        Alert.alert("Error", msg);
      }
    } finally {
      setLoading(false);
    }
  };

  const CONFIDENCE_COLORS = {
    high: "#22c55e",
    medium: "#eab308",
    low: "#ef4444",
  };

  const getConfColor = (conf) => {
    if (conf >= 0.8) return CONFIDENCE_COLORS.high;
    if (conf >= 0.6) return CONFIDENCE_COLORS.medium;
    return CONFIDENCE_COLORS.low;
  };

  const getConfLabel = (conf) => {
    const val = conf <= 1.0 ? conf * 100 : conf;
    if (val >= 80) return "High";
    if (val >= 60) return "Medium";
    return "Low";
  };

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
                      width: `${(result.confidence * 100).toFixed(0)}%`,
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
                {(result.confidence * 100).toFixed(1)}%
              </Text>
            </View>
          </View>

          {/* Top Breeds */}
          {result.top_breeds && result.top_breeds.length > 1 && (
            <View style={styles.topBreedsSection}>
              <Text style={[styles.topBreedsTitle, { color: theme.text }]}>
                Top Breed Matches
              </Text>
              {result.top_breeds.map((b, i) => (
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
                              width: `${(b.confidence * 100).toFixed(0)}%`,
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
                    {(b.confidence * 100).toFixed(1)}%
                  </Text>
                </View>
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
