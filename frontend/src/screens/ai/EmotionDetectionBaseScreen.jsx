import React, { useEffect, useRef, useState } from "react";
import { View, Text, StyleSheet, Alert, Linking } from "react-native";
import {
  useAudioRecorder,
  useAudioRecorderState,
  RecordingPresets,
  requestRecordingPermissionsAsync,
  setAudioModeAsync,
  createAudioPlayer,
} from "expo-audio";
import * as DocumentPicker from "expo-document-picker";
import Animated from "react-native-reanimated";
import { Ionicons } from "@expo/vector-icons";
import { useTheme } from "../../context/ThemeContext";
import { aiApi, runDeviceFirst } from "../../api/index";
import { Badge, Button, Card, Screen, ScreenHeader, enter, fadeIn } from "../../ui";
import { PetPicker } from "../../components/PetPicker";
import { invalidateAICache } from "../../utils/petHealthCache";
import { keepModelsWhile, useOnDevicePrewarm } from "../../hooks/useOnDeviceAi";
import { backgroundSaver, useScanSaveStatus } from "../../services/scanSync";
import {
  audioFilePart,
  describeAiError,
  extractPrediction,
  toFraction,
} from "./aiHelpers";
import {
  AiNoticeCard,
  AnalyzingCard,
  InfoNote,
  MicButton,
  OnDeviceBadge,
  OrDivider,
  ResultCard,
  ResultHero,
  RoundIconButton,
  SaveStatusNote,
  ScoreBar,
  TipBox,
  UnsavedNote,
  Waveform,
  confLabel,
  confTone,
} from "./aiUi";

// Pastel tone + emoji per emotion the models can return.
const EMOTION_META = {
  Angry: { tone: "rose", emoji: "😠" },
  Defense: { tone: "peach", emoji: "🛡️" },
  Distressed: { tone: "lavender", emoji: "😟" },
  Fighting: { tone: "rose", emoji: "💢" },
  Happy: { tone: "mint", emoji: "😊" },
  Calm: { tone: "mint", emoji: "😌" },
  Neutral: { tone: "sky", emoji: "😐" },
};
const metaFor = (emotion) => EMOTION_META[emotion] || { tone: "lavender", emoji: "🐾" };

const PET_CONFIG = {
  cat: {
    emoji: "🐱",
    title: "Cat Emotion Detection",
    subtitle: "Record or upload cat sounds to detect feline emotion using AI",
    detect: (formData) => aiApi.detectCatEmotion(formData),
    showBreakdown: true,
  },
  dog: {
    emoji: "🐶",
    title: "Dog Emotion Detection",
    subtitle: "Record or upload dog sounds to detect canine emotion using AI",
    detect: (formData) => aiApi.detectDogEmotion(formData),
    showBreakdown: true,
  },
};

const MIN_RECORDING_MS = 1000;

const formatDuration = (ms = 0) => {
  const totalSec = Math.floor(ms / 1000);
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
};

export default function EmotionDetectionBaseScreen({ navigation, route, petType }) {
  const { theme, type, radius } = useTheme();
  const routePetId = route?.params?.petId || null;
  const [selectedPetId, setSelectedPetId] = useState("");
  const petId = routePetId || selectedPetId || null;
  const [result, setResult] = useState(null);
  const [loading, setLoading] = useState(false);
  const [isRecording, setIsRecording] = useState(false);
  const [mismatchNote, setMismatchNote] = useState(null);
  // On-device result the backend couldn't save (offline).
  const [unsaved, setUnsaved] = useState(false);
  // On-device result being saved in the background (services/scanSync).
  const [saveId, setSaveId] = useState(null);
  const save = useScanSaveStatus(saveId);
  const lastUploadAtRef = useRef(0);
  const mountedRef = useRef(true);
  const busyRef = useRef(false);
  const sendingRef = useRef(false);

  // Recorded audio preview state
  const [recordedUri, setRecordedUri] = useState(null);
  const [uploadedName, setUploadedName] = useState(null);
  const [uploadedMime, setUploadedMime] = useState(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const soundRef = useRef(null);

  const recorder = useAudioRecorder(RecordingPresets.HIGH_QUALITY);
  const recorderState = useAudioRecorderState(recorder, 500);

  const config = PET_CONFIG[petType] || PET_CONFIG.cat;
  const petLabel = petType === "dog" ? "dog" : "cat";
  // Load the models while the screen is open and analyse a clip ahead of the tap.
  useOnDevicePrewarm({ feature: "emotion", species: petLabel, uri: recordedUri });

  const releasePlayer = () => {
    if (soundRef.current) {
      try {
        soundRef.current.remove();
      } catch {
        // already released
      }
      soundRef.current = null;
    }
  };

  // Release the preview player on unmount (recorder is released by its hook)
  // and stop state updates from in-flight requests.
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      releasePlayer();
      setAudioModeAsync({ allowsRecording: false }).catch(() => {});
    };
  }, []);

  const startRecording = async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    try {
      const perm = await requestRecordingPermissionsAsync();
      if (!perm.granted) {
        if (perm.canAskAgain === false) {
          Alert.alert(
            "Permission Required",
            "Microphone access is blocked. Enable it in Settings to record your pet.",
            [
              { text: "Cancel", style: "cancel" },
              { text: "Open Settings", onPress: () => Linking.openSettings().catch(() => {}) },
            ],
          );
        } else {
          Alert.alert("Permission Required", "Microphone access is needed.");
        }
        return;
      }

      await setAudioModeAsync({
        allowsRecording: true,
        playsInSilentMode: true,
      });

      await recorder.prepareToRecordAsync();
      recorder.record();
      if (!mountedRef.current) return;
      setIsRecording(true);
      setResult(null);
      setMismatchNote(null);
    } catch (err) {
      Alert.alert("Error", err?.message || "Could not start recording.");
    } finally {
      busyRef.current = false;
    }
  };

  const stopRecording = async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    const durationMs = recorderState?.durationMillis || 0;
    setIsRecording(false);
    try {
      await recorder.stop();
      // Switch back to playback mode so the preview plays through the
      // loudspeaker on iOS instead of the earpiece.
      await setAudioModeAsync({ allowsRecording: false, playsInSilentMode: true });
      const uri = recorder.uri;
      if (!mountedRef.current) return;
      if (!uri) {
        Alert.alert("Recording Failed", "No audio was captured. Please try again.");
        return;
      }
      if (durationMs > 0 && durationMs < MIN_RECORDING_MS) {
        Alert.alert("Too Short", `Please record at least a second of your ${petLabel}'s sound.`);
        return;
      }
      // Don't auto-analyze — store URI for preview
      setRecordedUri(uri);
      setUploadedName(null);
      setUploadedMime(null);
    } catch (err) {
      Alert.alert("Error", err?.message || "Could not stop recording.");
    } finally {
      busyRef.current = false;
    }
  };

  const playPreview = async () => {
    if (!recordedUri) return;
    try {
      releasePlayer();
      await setAudioModeAsync({
        allowsRecording: false,
        playsInSilentMode: true,
      });
      const sound = createAudioPlayer({ uri: recordedUri });
      soundRef.current = sound;
      setIsPlaying(true);
      sound.addListener("playbackStatusUpdate", (status) => {
        if (status.didJustFinish && mountedRef.current) {
          setIsPlaying(false);
        }
      });
      sound.play();
    } catch (err) {
      Alert.alert("Playback Error", err?.message || "Could not play this file.");
      setIsPlaying(false);
    }
  };

  const stopPreview = async () => {
    if (soundRef.current) {
      try {
        soundRef.current.pause();
        await soundRef.current.seekTo(0);
      } catch {
        // ignore
      }
      setIsPlaying(false);
    }
  };

  const discardRecording = async () => {
    releasePlayer();
    setRecordedUri(null);
    setUploadedName(null);
    setUploadedMime(null);
    setIsPlaying(false);
  };

  const analyzeRecording = async () => {
    if (!recordedUri) return;
    if (soundRef.current) {
      releasePlayer();
      setIsPlaying(false);
    }
    const ok = await sendAudio(recordedUri, uploadedName, uploadedMime);
    // Keep the clip on failure so the user can retry without re-recording.
    if (ok && mountedRef.current) {
      setRecordedUri(null);
      setUploadedName(null);
      setUploadedMime(null);
    }
  };

  const pickAudio = async () => {
    try {
      // The file picker sends the app to the background: keep the on-device
      // models loaded for the analysis that follows.
      const res = await keepModelsWhile(() =>
        DocumentPicker.getDocumentAsync({
          type: "audio/*",
          copyToCacheDirectory: true,
        }),
      );
      if (!res.canceled && res.assets?.[0]) {
        const asset = res.assets[0];
        if (asset.size && asset.size > 20 * 1024 * 1024) {
          Alert.alert("File Too Large", "Please choose an audio file under 20 MB.");
          return;
        }
        setRecordedUri(asset.uri);
        setUploadedName(asset.name || "upload");
        setUploadedMime(asset.mimeType || null);
        setResult(null);
        setMismatchNote(null);
      }
    } catch (err) {
      Alert.alert("Error", err?.message || "Could not open the file picker.");
    }
  };

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  /** Returns true when a prediction was produced. */
  const sendAudio = async (uri, name, mimeType = null) => {
    // Ref, not state: a fast double tap fires before `loading` re-renders.
    if (sendingRef.current) return false;
    sendingRef.current = true;

    setLoading(true);
    setResult(null);
    setMismatchNote(null);
    setUnsaved(false);
    setSaveId(null);
    try {
      const elapsed = Date.now() - lastUploadAtRef.current;
      const minGapMs = 1200;
      if (elapsed < minGapMs) {
        await sleep(minGapMs - elapsed);
      }

      // On the phone when possible: the result shows at once and the clip +
      // result are uploaded in the background, so the scan is saved to history
      // exactly as before. Otherwise the server analyses it (aiApi already
      // retries transient network failures).
      const audioPart = audioFilePart(uri, name || "recording.m4a", mimeType);
      const { response, deviceResult, saveError, save: queued } = await runDeviceFirst({
        runOnDevice: (ondevice) => ondevice.detectEmotion(petLabel, uri),
        buildForm: () => {
          const fd = new FormData();
          fd.append("audio", audioPart);
          if (petId) fd.append("pet_id", petId);
          return fd;
        },
        upload: config.detect,
        keepUnsaved: true,
        background: backgroundSaver({
          endpoint: `ai/emotion/${petLabel}`,
          fileField: "audio",
          file: audioPart,
          fields: { pet_id: petId },
          meta: { predictionType: `emotion_${petLabel}` },
        }),
      });
      const prediction = response ? extractPrediction(response.data) : { ...deviceResult, engine: "device" };
      if (!prediction?.emotion) {
        throw new Error("The AI service returned an unexpected response.");
      }
      if (!mountedRef.current) return true;
      setUnsaved(saveError || false);
      setSaveId(queued?.id || null);
      setResult(prediction);
      // New scan saved — drop cached history so dashboards show it.
      // (A background save does this itself once it is stored.)
      if (response) invalidateAICache(petId);
      return true;
    } catch (err) {
      if (!mountedRef.current) return false;
      const info = describeAiError(err, petLabel);
      if (info.inline) {
        setMismatchNote({ title: info.title, message: info.message });
      }
      Alert.alert(info.title, info.message, [{ text: "OK" }]);
      return false;
    } finally {
      lastUploadAtRef.current = Date.now();
      sendingRef.current = false;
      if (mountedRef.current) setLoading(false);
    }
  };

  const confidencePct = result ? toFraction(result.confidence) * 100 : 0;
  const breakdown =
    result?.all_emotions && typeof result.all_emotions === "object"
      ? Object.entries(result.all_emotions)
          .map(([emotion, score]) => [emotion, toFraction(score)])
          .sort(([, a], [, b]) => b - a)
      : [];

  const recordDisabled = loading || !!recordedUri;
  const recordLabel = isRecording
    ? `Stop Recording  ${formatDuration(recorderState?.durationMillis)}`
    : "Start Recording";
  const meta = result ? metaFor(result.emotion) : null;

  return (
    <Screen>
      <ScreenHeader
        title={config.title}
        emoji={config.emoji}
        tone="lavender"
        subtitle={config.subtitle}
      />

      {!routePetId && (
        <PetPicker
          label="Save result to (optional)"
          optional
          noneLabel="Don't link a pet"
          species={petLabel}
          value={selectedPetId}
          onChange={setSelectedPetId}
        />
      )}

      <Card index={0} style={styles.captureCard}>
        <View style={styles.cardTitleRow}>
          <Ionicons name="radio-outline" size={18} color={theme.primary} />
          <Text style={[type.title, styles.flex1, { color: theme.text }]}>Capture Audio</Text>
          {isRecording ? <Badge label="REC" status="critical" dot size="sm" /> : null}
        </View>

        <MicButton
          recording={isRecording}
          onPress={isRecording ? stopRecording : startRecording}
          disabled={recordDisabled}
          accessibilityLabel={recordLabel}
        />
        <Text
          style={[
            type.title,
            styles.center,
            { color: isRecording ? theme.error : recordDisabled ? theme.textMuted : theme.text },
          ]}
        >
          {recordLabel}
        </Text>
        <Text style={[type.small, styles.center, { color: theme.textSecondary, marginTop: 2 }]}>
          {isRecording
            ? `Listening… keep the phone close to your ${petLabel}.`
            : recordedUri
            ? "Your clip is ready below. Analyze it, or discard it to record again."
            : `Tap the mic and let your ${petLabel} do the talking.`}
        </Text>

        <OrDivider />
        <Button
          title="Upload Audio File"
          icon="folder-open-outline"
          onPress={pickAudio}
          variant="secondary"
          disabled={loading || !!recordedUri || isRecording}
          fullWidth
        />
      </Card>

      {/* Recorded audio preview */}
      {recordedUri && !loading && (
        <Animated.View entering={enter()}>
          <Card style={styles.previewCard}>
            <View style={styles.cardTitleRow}>
              <View style={[styles.iconBubble, { backgroundColor: theme.pastel.lavender.bg, borderRadius: radius.md }]}>
                <Ionicons
                  name={uploadedName ? "document-attach-outline" : "mic-outline"}
                  size={18}
                  color={theme.pastel.lavender.fg}
                />
              </View>
              <View style={styles.flex1}>
                <Text style={[type.title, { color: theme.text }]}>
                  {uploadedName ? "File Ready" : "Recording Ready"}
                </Text>
                {uploadedName ? (
                  <Text style={[type.caption, { color: theme.textSecondary }]} numberOfLines={1}>
                    {uploadedName}
                  </Text>
                ) : null}
              </View>
            </View>

            <View style={[styles.playerRow, { backgroundColor: theme.surfaceAlt, borderRadius: radius.md }]}>
              <RoundIconButton
                name={isPlaying ? "stop" : "play"}
                onPress={isPlaying ? stopPreview : playPreview}
                color={isPlaying ? theme.error : theme.primary}
                iconColor={isPlaying ? theme.onError : theme.onPrimary}
                accessibilityLabel={isPlaying ? "Stop preview" : "Play preview"}
              />
              <Waveform playing={isPlaying} color={isPlaying ? theme.primary : theme.borderStrong} />
            </View>

            <View style={styles.previewActions}>
              <Button
                title="Discard"
                icon="trash-outline"
                onPress={discardRecording}
                variant="secondary"
                style={styles.flex1}
              />
              <Button
                title="Analyze AI"
                icon="sparkles"
                onPress={analyzeRecording}
                style={styles.flex1}
              />
            </View>
          </Card>
        </Animated.View>
      )}

      {loading && <AnalyzingCard label="Analyzing pet emotions..." />}

      {mismatchNote && !loading && (
        <AiNoticeCard
          title={mismatchNote.title}
          message={mismatchNote.message}
          mascot="oops"
          tip={`Tip: record close to your ${petLabel} in a quiet room 🎧`}
        />
      )}

      {result && meta && (
        <ResultCard tone={meta.tone}>
          <ResultHero
            emoji={meta.emoji}
            tone={meta.tone}
            kicker={`Your ${petLabel} sounds…`}
            title={result.emotion}
          >
            <Badge
              label={`${confLabel(confidencePct / 100)} confidence`}
              tone={confTone(confidencePct / 100)}
              icon="pulse"
            />
            <OnDeviceBadge result={result} />
          </ResultHero>

          <ScoreBar
            label="Confidence"
            value={confidencePct / 100}
            tone={meta.tone}
            labelWidth={84}
            strong
          />
          <Text style={[type.caption, styles.center, { color: theme.textSecondary, marginBottom: 12 }]}>
            Confidence: {confidencePct.toFixed(1)}%
          </Text>

          {result.advice ? (
            <Animated.View entering={fadeIn(160, 220)}>
              <TipBox icon="bulb-outline" tone="butter" style={styles.blockGap}>
                {result.advice}
              </TipBox>
            </Animated.View>
          ) : null}

          {config.showBreakdown && breakdown.length > 0 && (
            <View style={styles.blockGap}>
              <Text style={[type.overline, { color: theme.textSecondary, marginBottom: 10 }]}>
                Emotion Breakdown
              </Text>
              {breakdown.map(([emotion, score], i) => (
                <ScoreBar
                  key={emotion}
                  label={emotion}
                  value={score}
                  tone={metaFor(emotion).tone}
                  index={i}
                  labelWidth={80}
                  strong={emotion === result.emotion}
                />
              ))}
            </View>
          )}
          {saveId ? (
            <SaveStatusNote state={save.state} message={save.message} onRetry={save.retry} onDiscard={save.discard} />
          ) : null}
          {unsaved ? <UnsavedNote error={unsaved} /> : null}
          <InfoNote>
            AI estimate from sound only — always consider your {petLabel}'s body language too.
          </InfoNote>
        </ResultCard>
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  flex1: { flex: 1 },
  center: { textAlign: "center" },
  captureCard: { paddingVertical: 18 },
  cardTitleRow: { flexDirection: "row", alignItems: "center", gap: 10, marginBottom: 6 },
  iconBubble: { width: 36, height: 36, alignItems: "center", justifyContent: "center" },
  previewCard: { marginTop: 10 },
  playerRow: { flexDirection: "row", alignItems: "center", gap: 12, padding: 12, marginVertical: 12 },
  previewActions: { flexDirection: "row", gap: 12 },
  blockGap: { marginTop: 12 },
});
