import React, { useEffect, useRef, useState } from "react";
import { View, Text, StyleSheet, Alert } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import Animated from "react-native-reanimated";
import { useTheme } from "../../context/ThemeContext";
import { aiApi, runDeviceFirst } from "../../api/index";
import { Badge, Button, Screen, ScreenHeader, fadeIn } from "../../ui";
import AttachToPetSheet from "../../components/AttachToPetSheet";
import { invalidateAICache } from "../../utils/petHealthCache";
import { backgroundSaver, useScanSaveStatus } from "../../services/scanSync";
import { useOnDevicePrewarm } from "../../hooks/useOnDeviceAi";
import {
  pickImageAsset,
  imageFilePart,
  scanErrorInfo,
  extractPrediction,
  toPercent,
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
  ResultSaveNote,
  ScanTargetBar,
  ScoreBar,
  TipBox,
  confLabel,
  confTone,
  useScanTarget,
} from "./aiUi";
import { changeTarget, possessive, speciesLabel, switchSpecies } from "./checks";

// Pastel tone per severity level the model reports.
const SEVERITY_TONES = {
  normal: "mint",
  mild: "butter",
  moderate: "peach",
  severe: "rose",
};

export default function EyeDiseaseDetectionScreen({ navigation, route }) {
  const { theme, type, radius } = useTheme();
  const petType = route?.params?.petType || "cat";
  // Who this check is for: a pet from the route params, or a quick check.
  const target = useScanTarget(route, petType);
  const check = target.check || "eye";
  // "Check as a cat" hands the same photo over in the params.
  const [imageAsset, setImageAsset] = useState(() => route?.params?.imageAsset || null);
  const imageUri = imageAsset?.uri || null;
  // Load the models while the screen is open and analyse a picked photo ahead of the tap.
  useOnDevicePrewarm({ feature: "eye", species: petType, uri: imageUri });
  const [result, setResult] = useState(null);
  // Who the shown result was for (captured when Analyze was pressed).
  const [resultTarget, setResultTarget] = useState(null);
  // response.data of a synchronous save (prediction + server warning).
  const [serverData, setServerData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [errorNote, setErrorNote] = useState(null);
  // On-device result the backend couldn't save (offline).
  const [unsaved, setUnsaved] = useState(false);
  // On-device result being saved in the background (services/scanSync).
  const [saveId, setSaveId] = useState(null);
  const save = useScanSaveStatus(saveId);
  // "Add to a pet" sheet for a quick check, and the pet it was added to.
  const [attachFor, setAttachFor] = useState(null);
  const [linkedPet, setLinkedPet] = useState(null);
  const mountedRef = useRef(true);
  // Refs, not state: a fast double tap fires before `loading` re-renders.
  const analyzingRef = useRef(false);
  const pickingRef = useRef(false);
  const autoRanRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Opened by "Check as a cat/dog": analyse the passed photo once.
  useEffect(() => {
    if (autoRanRef.current || !route?.params?.autoRun || !imageUri) return;
    autoRanRef.current = true;
    navigation.setParams({ autoRun: undefined });
    analyze();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const pickImage = async (fromCamera = false) => {
    if (pickingRef.current) return;
    pickingRef.current = true;
    try {
      const asset = await pickImageAsset(fromCamera);
      if (asset && mountedRef.current) {
        setImageAsset(asset);
        setResult(null);
        setServerData(null);
        setErrorNote(null);
        setUnsaved(false);
        setSaveId(null);
      }
    } finally {
      pickingRef.current = false;
    }
  };

  const analyze = async () => {
    if (!imageUri) return Alert.alert("Add a photo first", "Take or choose a close-up photo of the eye.");
    if (analyzingRef.current) return;
    analyzingRef.current = true;
    const scanTarget = target;
    const scanAsset = imageAsset;
    setResult(null);
    setServerData(null);
    setErrorNote(null);
    setUnsaved(false);
    setSaveId(null);
    setLinkedPet(null);
    setLoading(true);
    try {
      // On the phone when possible: the result shows at once and the photo +
      // result are uploaded in the background, so the scan is saved to the
      // pet's history exactly as before. Otherwise the server analyses it.
      const imagePart = imageFilePart(scanAsset, "eye");
      const { response, deviceResult, saveError, save: queued } = await runDeviceFirst({
        runOnDevice: (ondevice) => ondevice.detectEyeDisease(petType, imageUri),
        buildForm: () => {
          const formData = new FormData();
          formData.append("image", imagePart);
          if (scanTarget.petId) formData.append("pet_id", scanTarget.petId);
          return formData;
        },
        upload: petType === "cat" ? aiApi.detectCatEyeDisease : aiApi.detectDogEyeDisease,
        keepUnsaved: true,
        background: backgroundSaver({
          endpoint: `ai/eye-disease/${petType}`,
          fileField: "image",
          file: imagePart,
          fields: { pet_id: scanTarget.petId || null },
          meta: { predictionType: `eye_disease_${petType}` },
        }),
      });
      const prediction = response ? extractPrediction(response.data) : { ...deviceResult, engine: "device" };
      if (!prediction?.disease) {
        throw new Error("The AI service returned an unexpected response.");
      }
      if (!mountedRef.current) return;
      setUnsaved(saveError || false);
      setSaveId(queued?.id || null);
      setServerData(response?.data || null);
      setResultTarget(scanTarget);
      setResult(prediction);
      // New scan saved - drop cached history so dashboards show it.
      // (A background save does this itself once it is stored.)
      if (response) Promise.resolve(invalidateAICache(scanTarget.petId)).catch(() => {});
    } catch (err) {
      if (!mountedRef.current) return;
      const info = scanErrorInfo(err, {
        species: petType,
        petName: scanTarget.petName,
        isQuick: scanTarget.isQuick,
        input: "image",
      });
      // Quick check of the other animal: offer the same photo as a cat/dog check.
      const switchLabel = info.switchTo ? `Check as a ${info.switchTo}` : null;
      const doSwitch = info.switchTo
        ? () =>
            switchSpecies(navigation, {
              check: scanTarget.check || "eye",
              species: info.switchTo,
              media: {
                imageAsset: { uri: scanAsset?.uri, fileName: scanAsset?.fileName, mimeType: scanAsset?.mimeType },
              },
            })
        : null;
      if (info.inline) setErrorNote({ ...info, action: doSwitch ? { label: switchLabel, onPress: doSwitch } : null });
      if (doSwitch) {
        Alert.alert(info.title, info.message, [
          { text: "Not now", style: "cancel" },
          { text: switchLabel, onPress: doSwitch },
        ]);
      } else {
        Alert.alert(info.title, info.message);
      }
    } finally {
      analyzingRef.current = false;
      if (mountedRef.current) setLoading(false);
    }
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
  const confidencePct = toPercent(result?.confidence) ?? 0;
  // Every condition the model scored, highest first (zero scores hidden).
  const otherFindings =
    result?.all_diseases && typeof result.all_diseases === "object"
      ? Object.entries(result.all_diseases)
          .map(([name, score]) => [String(name).replace(/_/g, " "), toFraction(score)])
          .filter(([, score]) => score > 0)
          .sort(([, a], [, b]) => b - a)
      : [];

  const confFraction = confidencePct / 100;

  const headerTitle = target.isQuick
    ? `${speciesLabel(petType)} eye check`
    : `${possessive(target.petName)} eye check`;
  const dropHint = target.isQuick
    ? `Tap to pick a sharp close-up of the ${petType}'s eye`
    : `Tap to pick a sharp close-up of ${possessive(target.petName)} eye`;
  const resultKicker =
    resultTarget && !resultTarget.isQuick ? `${possessive(resultTarget.petName)} eye check` : "Screening result";

  return (
    <View style={styles.flex1}>
      <Screen>
        <ScreenHeader
          title={headerTitle}
          emoji="👁️"
          tone="sky"
          subtitle="A sharp close-up of one eye works best"
        />

        <ScanTargetBar target={target} disabled={loading} onChange={() => changeTarget(navigation, check)} />

        <ImageDropZone
          uri={imageUri}
          placeholderEmoji="👁️"
          label="No image selected"
          hint={dropHint}
          onPress={() => pickImage(false)}
          disabled={loading}
          scanning={loading}
          tone="sky"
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
          title="Analyze photo"
          icon="sparkles"
          onPress={analyze}
          disabled={!imageUri}
          loading={loading}
          size="lg"
          fullWidth
          style={styles.mainCta}
        />

        {loading && <AnalyzingCard label="Checking the eyes..." />}

        {errorNote && !loading && (
          <AiNoticeCard
            title={errorNote.title}
            message={errorNote.message}
            mascot={errorNote.code === "no_detection" ? "cat" : "oops"}
            tip="Tip: hold the camera close, in good light, with the eye open and in focus 📸"
            action={errorNote.action || undefined}
          />
        )}

        {result && (
          <ResultCard tone={isHealthy ? "mint" : "rose"}>
            <ResultHero
              icon={isHealthy ? "checkmark-circle" : "alert-circle"}
              tone={isHealthy ? "mint" : "rose"}
              kicker={resultKicker}
              title={detectedDisease}
              titleColor={isHealthy ? theme.success : theme.error}
            >
              <Badge label={confLabel(confFraction)} tone={confTone(confFraction)} icon="pulse" />
              {severity ? (
                <Badge
                  label={`Severity: ${severity}`}
                  tone={SEVERITY_TONES[severity.toLowerCase()] || "sky"}
                  icon="speedometer-outline"
                />
              ) : null}
              <OnDeviceBadge result={result} />
            </ResultHero>

            <View style={styles.blockGap}>
              <ScoreBar label="Confidence" value={confFraction} tone={confTone(confFraction)} strong />
              <Text style={[type.caption, styles.center, { color: theme.textSecondary }]}>
                Confidence: {confidencePct.toFixed(1)}%
              </Text>
            </View>

            {result.recommendation ? (
              <TipBox icon="bulb-outline" tone="sky" style={styles.blockGap}>
                {result.recommendation}
              </TipBox>
            ) : null}

            {!isHealthy && (
              <Animated.View
                entering={fadeIn(160, 220)}
                style={[styles.alertBox, { backgroundColor: theme.errorSoft, borderRadius: radius.md }]}
              >
                <View style={styles.alertHeader}>
                  <Ionicons name="medkit-outline" size={18} color={theme.error} />
                  <Text style={[type.bodyStrong, styles.flex1, { color: theme.error }]}>
                    Please contact a vet as soon as possible.
                  </Text>
                </View>
                <Text style={[type.small, { color: theme.text, marginBottom: 8 }]}>
                  If a vet is not available right now, follow these precautions:
                </Text>
                {precautionTips.map((tip) => (
                  <View key={tip} style={styles.bulletRow}>
                    <Ionicons name="checkmark-circle-outline" size={15} color={theme.error} style={styles.bulletIcon} />
                    <Text style={[type.small, styles.flex1, { color: theme.text }]}>{tip}</Text>
                  </View>
                ))}
              </Animated.View>
            )}

            {otherFindings.length > 1 && (
              <View style={styles.blockGap}>
                <Text style={[type.overline, { color: theme.textSecondary, marginBottom: 10 }]}>
                  Detection Scores
                </Text>
                {otherFindings.map(([name, score], i) => (
                  <ScoreBar
                    key={name}
                    label={name}
                    value={score}
                    tone={name.toLowerCase() === "healthy" ? "mint" : "rose"}
                    index={i}
                    stacked
                    strong={name.toLowerCase() === normalizedDisease}
                  />
                ))}
              </View>
            )}

            <ResultSaveNote
              navigation={navigation}
              check="eye"
              target={resultTarget}
              response={serverData}
              save={saveId ? save : null}
              unsaved={unsaved}
              linkedPet={linkedPet}
              onAddToPet={setAttachFor}
            />
            <InfoNote>AI screening only, not a diagnosis. Please confirm with a veterinarian.</InfoNote>
          </ResultCard>
        )}
      </Screen>
      <AttachToPetSheet
        visible={Boolean(attachFor)}
        prediction={attachFor}
        onClose={() => setAttachFor(null)}
        onAttached={(pet) => setLinkedPet(pet)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  flex1: { flex: 1 },
  center: { textAlign: "center" },
  buttonRow: { flexDirection: "row", gap: 10, marginTop: 6, marginBottom: 10 },
  mainCta: { marginBottom: 10 },
  blockGap: { marginTop: 14 },
  alertBox: { padding: 14, marginTop: 14 },
  alertHeader: { flexDirection: "row", alignItems: "center", gap: 8, marginBottom: 6 },
  bulletRow: { flexDirection: "row", gap: 8, marginBottom: 6 },
  bulletIcon: { marginTop: 2 },
});
