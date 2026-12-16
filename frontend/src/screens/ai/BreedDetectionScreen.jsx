import React, { useEffect, useRef, useState } from "react";
import { View, Text, StyleSheet, Alert } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useTheme } from "../../context/ThemeContext";
import { aiApi, runDeviceFirst } from "../../api/index";
import { Badge, Button, Screen, ScreenHeader } from "../../ui";
import { PetPicker } from "../../components/PetPicker";
import { invalidatePetsCache, invalidateAICache } from "../../utils/petHealthCache";
import { backgroundSaver, useScanSaveStatus } from "../../services/scanSync";
import { useOnDevicePrewarm } from "../../hooks/useOnDeviceAi";
import {
  pickImageAsset,
  imageFilePart,
  describeAiError,
  extractPrediction,
  toFraction,
} from "./aiHelpers";
import {
  AiNoticeCard,
  AnalyzingCard,
  ImageDropZone,
  InfoNote,
  OnDeviceBadge,
  ResultCard,
  ResultHero,
  SaveStatusNote,
  ScoreBar,
  TipBox,
  UnsavedNote,
  confLabel,
  confTone,
} from "./aiUi";

// A runner-up this strong usually means the photo shows traits of both breeds.
const MIXED_RUNNER_UP_THRESHOLD = 0.25;

export default function BreedDetectionScreen({ navigation, route }) {
  const { theme, type, radius } = useTheme();
  const petType = route?.params?.petType || "cat";
  const routePetId = route?.params?.petId || null;
  const [selectedPetId, setSelectedPetId] = useState("");
  const petId = routePetId || selectedPetId || null;
  const petLabel = petType === "dog" ? "Dog" : "Cat";
  const petEmoji = petType === "dog" ? "🐶" : "🐱";
  const [imageAsset, setImageAsset] = useState(null);
  const imageUri = imageAsset?.uri || null;
  // Load the models while the screen is open and analyse a picked photo ahead of the tap.
  useOnDevicePrewarm({ feature: "breed", species: petType, uri: imageUri });
  const [result, setResult] = useState(null);
  const [loading, setLoading] = useState(false);
  const [errorNote, setErrorNote] = useState(null);
  // On-device result the backend couldn't save (offline).
  const [unsaved, setUnsaved] = useState(false);
  // On-device result being saved in the background (services/scanSync).
  const [saveId, setSaveId] = useState(null);
  const save = useScanSaveStatus(saveId);
  const mountedRef = useRef(true);
  // Refs, not state: a fast double tap fires before `loading` re-renders.
  const analyzingRef = useRef(false);
  const pickingRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const pickImage = async (fromCamera = false) => {
    if (pickingRef.current) return;
    pickingRef.current = true;
    try {
      const asset = await pickImageAsset(fromCamera);
      if (asset && mountedRef.current) {
        setImageAsset(asset);
        setResult(null);
        setErrorNote(null);
        setUnsaved(false);
        setSaveId(null);
      }
    } finally {
      pickingRef.current = false;
    }
  };

  const analyze = async () => {
    if (!imageUri) {
      return Alert.alert(
        "No Image",
        `Please select or capture a ${petLabel.toLowerCase()} photo first.`
      );
    }
    if (analyzingRef.current) return;
    analyzingRef.current = true;
    setResult(null);
    setErrorNote(null);
    setUnsaved(false);
    setSaveId(null);
    setLoading(true);
    try {
      // On the phone when possible: the result shows at once and the photo +
      // result are uploaded in the background, so the scan is saved (and the
      // pet's breed updated) exactly as before. Otherwise the server analyses it.
      const imagePart = imageFilePart(imageAsset, "pet");
      const { response, deviceResult, saveError, save: queued } = await runDeviceFirst({
        runOnDevice: (ondevice) => ondevice.detectBreed(petType, imageUri),
        buildForm: () => {
          const formData = new FormData();
          formData.append("image", imagePart);
          if (petId) formData.append("pet_id", petId);
          return formData;
        },
        upload: petType === "cat" ? aiApi.detectCatBreed : aiApi.detectDogBreed,
        keepUnsaved: true,
        background: backgroundSaver({
          endpoint: `ai/breed/${petType}`,
          fileField: "image",
          file: imagePart,
          fields: { pet_id: petId },
          meta: { predictionType: `breed_${petType}` },
        }),
      });
      const data = response ? extractPrediction(response.data) : { ...deviceResult, engine: "device" };
      if (!data?.breed) {
        throw new Error("The AI service returned an unexpected response.");
      }
      // New scan saved, and the backend copies the breed onto the pet record —
      // drop both caches so Dashboard / Pet Detail / Nutrition pick it up.
      // Cache clearing is best-effort: it must not turn a successful scan into an error.
      // (A background save does this itself once it is stored.)
      if (response) await Promise.all([invalidatePetsCache(), invalidateAICache(petId)]).catch(() => {});
      if (!mountedRef.current) return;
      setUnsaved(saveError || false);
      setSaveId(queued?.id || null);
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
      analyzingRef.current = false;
      if (mountedRef.current) setLoading(false);
    }
  };

  // Confidences may arrive as 0–1 (model output) or 0–100; normalise first.
  const pct = (conf) => `${(toFraction(conf) * 100).toFixed(1)}%`;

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

  const topFraction = result ? toFraction(result.confidence) : 0;

  return (
    <Screen>
      <ScreenHeader
        title={`${petLabel} Breed Detection`}
        emoji={petEmoji}
        tone="lavender"
        subtitle={`Upload or capture your ${petLabel.toLowerCase()}'s photo for AI breed identification`}
      />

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

      <ImageDropZone
        uri={imageUri}
        placeholderEmoji={petEmoji}
        label="No image selected"
        hint={`Tap to pick a clear, front-facing photo of your ${petLabel.toLowerCase()}`}
        onPress={() => pickImage(false)}
        disabled={loading}
        scanning={loading}
        tone="lavender"
      />

      <View style={styles.buttonRow}>
        <Button
          title="Camera"
          icon="camera-outline"
          onPress={() => pickImage(true)}
          disabled={loading}
          variant="secondary"
          style={styles.flex1}
        />
        <Button
          title="Gallery"
          icon="images-outline"
          onPress={() => pickImage(false)}
          disabled={loading}
          variant="secondary"
          style={styles.flex1}
        />
      </View>
      <Button
        title={`Identify ${petLabel} Breed`}
        icon="search"
        onPress={analyze}
        disabled={!imageUri}
        loading={loading}
        size="lg"
        fullWidth
        style={styles.mainCta}
      />

      {loading && <AnalyzingCard label={`Identifying ${petLabel.toLowerCase()} breed...`} />}

      {errorNote && !loading && (
        <AiNoticeCard
          title={errorNote.title}
          message={errorNote.message}
          mascot={errorNote.code === "no_detection" ? "cat" : "oops"}
          tip="Tip: good light and a close-up of the whole face work best 📸"
        />
      )}

      {result && !result.error && (
        <ResultCard tone={confTone(topFraction)}>
          <ResultHero
            emoji={petEmoji}
            tone="lavender"
            kicker="Best match"
            title={result.breed}
            titleColor={theme.text}
          >
            <Badge label={confLabel(topFraction)} tone={confTone(topFraction)} icon="pulse" />
            <OnDeviceBadge result={result} />
          </ResultHero>

          {isMixed && (
            <TipBox icon="git-merge-outline" tone="lavender" title="🧬 Possibly a mixed breed" style={styles.blockGap}>
              {mixLabel
                ? `Shows traits of ${mixLabel}. A DNA test or vet can confirm.`
                : "Traits of more than one breed were detected. A DNA test or vet can confirm."}
            </TipBox>
          )}

          <View style={styles.blockGap}>
            <ScoreBar label="Confidence" value={topFraction} tone={confTone(topFraction)} strong />
            <Text style={[type.caption, styles.center, { color: theme.textSecondary }]}>
              {pct(result.confidence)} sure it's a {result.breed}
            </Text>
          </View>

          {topMatches.length > 1 && (
            <View style={styles.blockGap}>
              <Text style={[type.overline, { color: theme.textSecondary, marginBottom: 8 }]}>
                Top Breed Matches
              </Text>
              {topMatches.map((b, i) => {
                const f = toFraction(b.confidence);
                const tone = confTone(f);
                const p = theme.pastel[tone];
                return (
                  <View
                    key={`${b.breed}-${i}`}
                    style={[
                      styles.breedRow,
                      i > 0 && { borderTopColor: theme.border, borderTopWidth: StyleSheet.hairlineWidth },
                    ]}
                  >
                    <View
                      style={[
                        styles.rank,
                        { backgroundColor: i === 0 ? p.bg : theme.surfaceAlt, borderRadius: radius.sm },
                      ]}
                    >
                      <Text style={[type.caption, { color: i === 0 ? p.fg : theme.textSecondary }]}>
                        #{i + 1}
                      </Text>
                    </View>
                    <View style={styles.flex1}>
                      <ScoreBar
                        label={b.breed}
                        value={f}
                        tone={tone}
                        index={i}
                        stacked
                        strong={i === 0}
                      />
                    </View>
                  </View>
                );
              })}
            </View>
          )}

          {saveId ? (
            <SaveStatusNote
              state={save.state}
              message={save.message}
              onRetry={save.retry}
              onDiscard={save.discard}
              savingLabel={petId ? "Saving… your pet's breed will be updated once it's saved" : undefined}
              savedLabel={petId ? "Saved to your pet's profile and health history" : undefined}
              offlineLabel={petId ? "Will save to history and update your pet's breed when you're back online" : undefined}
            />
          ) : petId && !unsaved && (
            <View style={[styles.savedRow, { backgroundColor: theme.successSoft, borderRadius: radius.md }]}>
              <Ionicons name="checkmark-circle" size={16} color={theme.success} />
              <Text style={[type.smallStrong, styles.flex1, { color: theme.text }]}>
                Saved to your pet's profile and health history
              </Text>
            </View>
          )}
          {unsaved ? <UnsavedNote error={unsaved} /> : null}
          <InfoNote>AI estimate from a single photo — a vet or DNA test gives the final word.</InfoNote>
        </ResultCard>
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  flex1: { flex: 1 },
  center: { textAlign: "center" },
  buttonRow: { flexDirection: "row", gap: 10, marginTop: 6, marginBottom: 10 },
  mainCta: { marginBottom: 10 },
  blockGap: { marginTop: 14 },
  breedRow: { flexDirection: "row", alignItems: "center", gap: 10, paddingTop: 10 },
  rank: { width: 32, height: 26, alignItems: "center", justifyContent: "center", marginBottom: 10 },
  savedRow: { flexDirection: "row", alignItems: "center", gap: 8, padding: 10, marginTop: 14 },
});
