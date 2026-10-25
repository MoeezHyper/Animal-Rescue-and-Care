import React, { useEffect, useRef, useState } from "react";
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  TouchableOpacity,
  Alert,
  ActivityIndicator,
  Linking,
} from "react-native";
import {
  useAudioRecorder,
  useAudioRecorderState,
  RecordingPresets,
  requestRecordingPermissionsAsync,
  setAudioModeAsync,
  createAudioPlayer,
} from "expo-audio";
import * as DocumentPicker from "expo-document-picker";
import { useTheme } from "../../context/ThemeContext";
import { aiApi } from "../../api/index";
import { Card } from "../../components/Card";
import { Button } from "../../components/Button";
import { PetPicker } from "../../components/PetPicker";
import { invalidateAICache } from "../../utils/petHealthCache";
import {
  audioFilePart,
  describeAiError,
  extractPrediction,
  toFraction,
} from "./aiHelpers";

const EMOTION_COLORS = {
  Angry: "#ef4444",
  Defense: "#f59e0b",
  Distressed: "#8b5cf6",
  Fighting: "#dc2626",
  Happy: "#22c55e",
  Calm: "#10b981",
  Neutral: "#64748b",
};

const PET_CONFIG = {
  cat: {
    title: "🐱 Cat Emotion Detection",
    subtitle: "Record or upload cat sounds to detect feline emotion using AI",
    detect: (formData) => aiApi.detectCatEmotion(formData),
    showBreakdown: true,
  },
  dog: {
    title: "🐶 Dog Emotion Detection",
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
  const { theme } = useTheme();
  const routePetId = route?.params?.petId || null;
  const [selectedPetId, setSelectedPetId] = useState("");
  const petId = routePetId || selectedPetId || null;
  const [result, setResult] = useState(null);
  const [loading, setLoading] = useState(false);
  const [isRecording, setIsRecording] = useState(false);
  const [mismatchNote, setMismatchNote] = useState(null);
  const lastUploadAtRef = useRef(0);
  const mountedRef = useRef(true);
  const busyRef = useRef(false);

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
      const res = await DocumentPicker.getDocumentAsync({
        type: "audio/*",
        copyToCacheDirectory: true,
      });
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
    if (loading) return false;

    setLoading(true);
    setResult(null);
    setMismatchNote(null);
    try {
      const elapsed = Date.now() - lastUploadAtRef.current;
      const minGapMs = 1200;
      if (elapsed < minGapMs) {
        await sleep(minGapMs - elapsed);
      }

      const fd = new FormData();
      fd.append("audio", audioFilePart(uri, name || "recording.m4a", mimeType));
      if (petId) fd.append("pet_id", petId);

      // aiApi already retries transient network failures.
      const response = await config.detect(fd);
      const prediction = extractPrediction(response.data);
      if (!prediction?.emotion) {
        throw new Error("The AI service returned an unexpected response.");
      }
      if (!mountedRef.current) return true;
      setResult(prediction);
      // New scan saved — drop cached history so dashboards show it.
      invalidateAICache(petId);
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

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: theme.background }}
      contentContainerStyle={styles.container}
    >
      <View style={styles.header}>
        <TouchableOpacity
          onPress={() => navigation.goBack()}
          style={styles.backBtn}
        >
          <Text style={[styles.backText, { color: theme.primary }]}>
            ← Back
          </Text>
        </TouchableOpacity>
        <Text style={[styles.title, { color: theme.text }]}>
          {config.title}
        </Text>
        <Text style={[styles.subtitle, { color: theme.textSecondary }]}>
          {config.subtitle}
        </Text>
      </View>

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

      <Card style={styles.controlCard}>
        <Text style={[styles.cardTitle, { color: theme.text }]}>
          Capture Audio
        </Text>
        <TouchableOpacity
          onPress={isRecording ? stopRecording : startRecording}
          disabled={loading || !!recordedUri}
          style={[
            styles.recordBtn,
            { backgroundColor: isRecording ? theme.error : theme.primary },
            (loading || !!recordedUri) && { opacity: 0.6 },
          ]}
          activeOpacity={0.8}
        >
          <Text style={styles.recordBtnText}>
            {isRecording
              ? `Stop Recording  ${formatDuration(recorderState?.durationMillis)}`
              : "Start Recording"}
          </Text>
        </TouchableOpacity>
        <Button
          title="📁 Upload Audio File"
          onPress={pickAudio}
          variant="secondary"
          disabled={loading || !!recordedUri || isRecording}
          style={{ marginTop: 10 }}
        />
      </Card>

      {/* Recorded audio preview */}
      {recordedUri && !loading && (
        <Card style={[styles.previewCard, { borderColor: theme.border, backgroundColor: theme.card }]}>
          <View style={styles.previewHeader}>
            <Text style={[styles.previewTitle, { color: theme.text }]}>
              {uploadedName ? '📁 File Ready' : '🎙️ Recording Ready'}
            </Text>
            {uploadedName && (
              <Text style={[styles.previewFilename, { color: theme.textSecondary }]} numberOfLines={1}>
                {uploadedName}
              </Text>
            )}
          </View>

          <View style={[styles.playerRow, { backgroundColor: theme.background }]}>
            <TouchableOpacity
              onPress={isPlaying ? stopPreview : playPreview}
              style={[styles.playCircle, { backgroundColor: isPlaying ? theme.error : theme.primary }]}
              activeOpacity={0.8}
            >
              <Text style={[styles.playCircleText, !isPlaying && { marginLeft: 2 }]}>
                {isPlaying ? "⏹" : "▶"}
              </Text>
            </TouchableOpacity>

            <View style={styles.waveformContainer}>
               <Text style={[styles.waveformText, { color: isPlaying ? theme.primary : theme.textSecondary }]} numberOfLines={1}>
                 ılılılllıılılıllllıılılllılılı
               </Text>
            </View>
          </View>

          <View style={styles.previewActions}>
            <TouchableOpacity
              onPress={discardRecording}
              style={[styles.actionBtn, styles.deleteBtn, { borderColor: theme.border }]}
              activeOpacity={0.8}
            >
              <Text style={[styles.deleteBtnText, { color: theme.textSecondary }]}>Discard</Text>
            </TouchableOpacity>
            <TouchableOpacity
              onPress={analyzeRecording}
              style={[styles.actionBtn, { backgroundColor: theme.primary }]}
              activeOpacity={0.8}
            >
              <Text style={styles.analyzeBtnText}>✨ Analyze AI</Text>
            </TouchableOpacity>
          </View>
        </Card>
      )}

      {loading && (
        <Card style={styles.loadingCard}>
          <ActivityIndicator size="large" color={theme.primary} />
          <Text style={[styles.loadingText, { color: theme.textSecondary }]}>
            Analyzing pet emotions...
          </Text>
        </Card>
      )}

      {mismatchNote && !loading && (
        <Card
          style={[
            styles.mismatchCard,
            { backgroundColor: '#fff3cd', borderColor: '#f59e0b' },
          ]}
        >
          <Text style={styles.mismatchIcon}>⚠️</Text>
          <Text style={styles.mismatchTitle}>{mismatchNote.title}</Text>
          <Text style={styles.mismatchBody}>{mismatchNote.message}</Text>
        </Card>
      )}

      {result && (
        <Card
          style={[
            styles.resultCard,
            { borderColor: EMOTION_COLORS[result.emotion] || theme.primary },
          ]}
        >
          <Text
            style={[
              styles.emotionLabel,
              { color: EMOTION_COLORS[result.emotion] || theme.primary },
            ]}
          >
            {result.emotion}
          </Text>
          <Text style={[styles.confidence, { color: theme.textSecondary }]}>
            Confidence: {confidencePct.toFixed(1)}%
          </Text>
          {result.advice && (
            <Text style={[styles.advice, { color: theme.text }]}>
              💡 {result.advice}
            </Text>
          )}

          {config.showBreakdown && breakdown.length > 0 && (
            <>
              <Text style={[styles.chartTitle, { color: theme.text }]}>
                Emotion Breakdown
              </Text>
              {breakdown.map(([emotion, score]) => (
                <View key={emotion} style={styles.barRow}>
                  <Text
                    style={[styles.barLabel, { color: theme.textSecondary }]}
                    numberOfLines={1}
                  >
                    {emotion}
                  </Text>
                  <View
                    style={[
                      styles.barTrack,
                      { backgroundColor: theme.border },
                    ]}
                  >
                    <View
                      style={[
                        styles.barFill,
                        {
                          width: `${(score * 100).toFixed(0)}%`,
                          backgroundColor:
                            EMOTION_COLORS[emotion] || theme.primary,
                        },
                      ]}
                    />
                  </View>
                  <Text
                    style={[styles.barPct, { color: theme.textSecondary }]}
                  >
                    {(score * 100).toFixed(0)}%
                  </Text>
                </View>
              ))}
            </>
          )}
          <Text style={[styles.disclaimer, { color: theme.textSecondary }]}>
            AI estimate from sound only — always consider your {petLabel}'s body language too.
          </Text>
        </Card>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { padding: 20, paddingTop: 60, paddingBottom: 40 },
  header: { marginBottom: 24 },
  backBtn: { marginBottom: 12 },
  backText: { fontSize: 15, fontWeight: "600" },
  title: { fontSize: 24, fontWeight: "800", marginBottom: 6 },
  subtitle: { fontSize: 13, lineHeight: 20 },
  controlCard: { marginBottom: 16 },
  cardTitle: { fontSize: 16, fontWeight: "700", marginBottom: 16 },
  recordBtn: { paddingVertical: 16, borderRadius: 12, alignItems: "center" },
  recordBtnText: { color: "#fff", fontSize: 16, fontWeight: "700" },
  previewCard: {
    borderWidth: 1,
    borderRadius: 16,
    marginBottom: 16,
    padding: 16,
  },
  previewHeader: { marginBottom: 16 },
  previewTitle: { fontSize: 16, fontWeight: "700" },
  previewFilename: { fontSize: 12, marginTop: 4 },
  playerRow: {
    flexDirection: "row",
    alignItems: "center",
    padding: 12,
    borderRadius: 12,
    marginBottom: 16,
  },
  playCircle: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: "center",
    justifyContent: "center",
    marginRight: 12,
  },
  playCircleText: { color: "#fff", fontSize: 18 },
  waveformContainer: { flex: 1, overflow: "hidden" },
  waveformText: { fontSize: 16, letterSpacing: 2 },
  previewActions: {
    flexDirection: "row",
    gap: 12,
  },
  actionBtn: {
    flex: 1,
    paddingVertical: 14,
    borderRadius: 12,
    alignItems: "center",
  },
  deleteBtn: {
    backgroundColor: "transparent",
    borderWidth: 1,
  },
  deleteBtnText: { fontSize: 15, fontWeight: "600" },
  analyzeBtnText: { color: "#fff", fontSize: 15, fontWeight: "700" },
  loadingCard: { alignItems: "center", paddingVertical: 30, marginBottom: 16 },
  loadingText: { marginTop: 12, fontSize: 14 },
  mismatchCard: {
    borderWidth: 2,
    borderRadius: 12,
    padding: 16,
    marginBottom: 16,
    alignItems: 'center',
  },
  mismatchIcon: { fontSize: 28, marginBottom: 6 },
  mismatchTitle: { fontSize: 15, fontWeight: '800', color: '#92400e', marginBottom: 6 },
  mismatchBody: { fontSize: 13, color: '#78350f', textAlign: 'center', lineHeight: 20 },
  resultCard: { borderWidth: 2, marginBottom: 16 },
  emotionLabel: {
    fontSize: 36,
    fontWeight: "900",
    textAlign: "center",
    marginBottom: 4,
  },
  confidence: { textAlign: "center", fontSize: 13, marginBottom: 12 },
  advice: {
    fontSize: 14,
    lineHeight: 20,
    marginBottom: 16,
    padding: 12,
    backgroundColor: "rgba(0,0,0,0.04)",
    borderRadius: 10,
  },
  chartTitle: { fontSize: 14, fontWeight: "700", marginBottom: 12 },
  barRow: {
    flexDirection: "row",
    alignItems: "center",
    marginBottom: 8,
    gap: 8,
  },
  barLabel: { width: 76, fontSize: 12 },
  barTrack: { flex: 1, height: 8, borderRadius: 4, overflow: "hidden" },
  barFill: { height: "100%", borderRadius: 4 },
  barPct: { width: 36, textAlign: "right", fontSize: 11 },
  disclaimer: { fontSize: 11, marginTop: 8, fontStyle: "italic", textAlign: "center" },
});
