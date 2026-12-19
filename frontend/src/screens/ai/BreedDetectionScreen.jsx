import React, { useEffect, useRef, useState } from "react";
import { View, Text, StyleSheet, Alert } from "react-native";
import { useTheme } from "../../context/ThemeContext";
import { aiApi, runDeviceFirst } from "../../api/index";
import { Badge, Button, PetFace, Screen, ScreenHeader } from "../../ui";
import AttachToPetSheet from "../../components/AttachToPetSheet";
import { invalidatePetsCache, invalidateAICache } from "../../utils/petHealthCache";
import { backgroundSaver, useScanSaveStatus } from "../../services/scanSync";
import { useOnDevicePrewarm } from "../../hooks/useOnDeviceAi";
import {
  pickImageAsset,
  imageFilePart,
  scanErrorInfo,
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
  ResultSaveNote,
  ScanTargetBar,
  ScoreBar,
  TipBox,
  confLabel,
  confTone,
  useScanTarget,
} from "./aiUi";
import { changeTarget, possessive, speciesLabel, switchSpecies } from "./checks";

// A runner-up this strong usually means the photo shows traits of both breeds.
const MIXED_RUNNER_UP_THRESHOLD = 0.25;

export default function BreedDetectionScreen({ navigation, route }) {
  const { theme, type, radius } = useTheme();
  const petType = route?.params?.petType || "cat";
  const petKind = petType === "dog" ? "dog" : "cat";
  // Who this check is for: a pet from the route params, or a quick check.
  const target = useScanTarget(route, petType);
  const check = target.check || "breed";
  // "Check as a dog" hands the same photo over in the params.
  const [imageAsset, setImageAsset] = useState(() => route?.params?.imageAsset || null);
  const imageUri = imageAsset?.uri || null;
  // Load the models while the screen is open and analyse a picked photo ahead of the tap.
  useOnDevicePrewarm({ feature: "breed", species: petType, uri: imageUri });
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
    if (!imageUri) return Alert.alert("Add a photo first", "Take or choose a clear photo of the face.");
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
      // result are uploaded in the background, so the scan is saved (and the
      // pet's breed updated) exactly as before. Otherwise the server analyses it.
      const imagePart = imageFilePart(scanAsset, "pet");
      const { response, deviceResult, saveError, save: queued } = await runDeviceFirst({
        runOnDevice: (ondevice) => ondevice.detectBreed(petType, imageUri),
        buildForm: () => {
          const formData = new FormData();
          formData.append("image", imagePart);
          if (scanTarget.petId) formData.append("pet_id", scanTarget.petId);
          return formData;
        },
        upload: petType === "cat" ? aiApi.detectCatBreed : aiApi.detectDogBreed,
        keepUnsaved: true,
        background: backgroundSaver({
          endpoint: `ai/breed/${petType}`,
          fileField: "image",
          file: imagePart,
          fields: { pet_id: scanTarget.petId || null },
          meta: { predictionType: `breed_${petType}` },
        }),
      });
      const data = response ? extractPrediction(response.data) : { ...deviceResult, engine: "device" };
      if (!data?.breed) {
        throw new Error("The AI service returned an unexpected response.");
      }
      // New scan saved, and the backend copies the breed onto the pet record -
      // drop both caches so Dashboard / Pet Detail / Nutrition pick it up.
      // Cache clearing is best-effort: it must not turn a successful scan into an error.
      // (A background save does this itself once it is stored.)
      if (response) await Promise.all([invalidatePetsCache(), invalidateAICache(scanTarget.petId)]).catch(() => {});
      if (!mountedRef.current) return;
      setUnsaved(saveError || false);
      setSaveId(queued?.id || null);
      setServerData(response?.data || null);
      setResultTarget(scanTarget);
      setResult(data);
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
              check: scanTarget.check || "breed",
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

  const headerTitle = target.isQuick
    ? `${speciesLabel(petKind)} breed check`
    : `${possessive(target.petName)} breed check`;
  const headerSubtitle = target.isQuick
    ? "A clear photo of the face works best"
    : `A clear photo of ${possessive(target.petName)} face works best`;
  const dropHint = target.isQuick
    ? `Tap to pick a clear, front-facing photo of the ${petKind}`
    : `Tap to pick a clear, front-facing photo of ${target.petName}`;
  const resultKicker =
    resultTarget && !resultTarget.isQuick ? `${possessive(resultTarget.petName)} best match` : "Best match";

  return (
    <View style={styles.flex1}>
      <Screen>
        <ScreenHeader
          title={headerTitle}
          art={<PetFace species={petKind} size={26} />}
          tone="lavender"
          subtitle={headerSubtitle}
        />

        <ScanTargetBar target={target} disabled={loading} onChange={() => changeTarget(navigation, check)} />

        <ImageDropZone
          uri={imageUri}
          placeholderArt={<PetFace species={petKind} size={46} />}
          label="No image selected"
          hint={dropHint}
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
          title="Analyze photo"
          icon="search"
          onPress={analyze}
          disabled={!imageUri}
          loading={loading}
          size="lg"
          fullWidth
          style={styles.mainCta}
        />

        {loading && <AnalyzingCard label="Finding the breed..." />}

        {errorNote && !loading && (
          <AiNoticeCard
            title={errorNote.title}
            message={errorNote.message}
            mascot={errorNote.code === "no_detection" ? "cat" : "oops"}
            tip="Tip: good light and a close-up of the whole face work best 📸"
            action={errorNote.action || undefined}
          />
        )}

        {result && !result.error && (
          <ResultCard tone={confTone(topFraction)}>
            <ResultHero
              art={<PetFace species={petKind} size={52} />}
              tone="lavender"
              kicker={resultKicker}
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

            <ResultSaveNote
              navigation={navigation}
              check="breed"
              target={resultTarget}
              response={serverData}
              save={saveId ? save : null}
              unsaved={unsaved}
              linkedPet={linkedPet}
              onAddToPet={setAttachFor}
            />
            <InfoNote>AI estimate from a single photo. A vet or DNA test gives the final word.</InfoNote>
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
  breedRow: { flexDirection: "row", alignItems: "center", gap: 10, paddingTop: 10 },
  rank: { width: 32, height: 26, alignItems: "center", justifyContent: "center", marginBottom: 10 },
});
