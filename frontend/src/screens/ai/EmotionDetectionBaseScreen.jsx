import React, { useRef, useState } from "react";
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  TouchableOpacity,
  Alert,
  ActivityIndicator,
} from "react-native";
import { Audio } from "expo-av";
import * as DocumentPicker from "expo-document-picker";
import { useTheme } from "../../context/ThemeContext";
import { aiApi } from "../../api/index";
import { Card } from "../../components/Card";
import { Button } from "../../components/Button";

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
    showBreakdown: false,
  },
  dog: {
    title: "🐶 Dog Emotion Detection",
    subtitle: "Record or upload dog sounds to detect canine emotion using AI",
    detect: (formData) => aiApi.detectDogEmotion(formData),
    showBreakdown: false,
  },
};

export default function EmotionDetectionBaseScreen({ navigation, route, petType }) {
  const { theme } = useTheme();
  const petId = route?.params?.petId || null;
  const [recording, setRecording] = useState(null);
  const [result, setResult] = useState(null);
  const [loading, setLoading] = useState(false);
  const [isRecording, setIsRecording] = useState(false);
  const [mismatchNote, setMismatchNote] = useState(null);
  const lastUploadAtRef = useRef(0);

  // Recorded audio preview state
  const [recordedUri, setRecordedUri] = useState(null);
  const [uploadedName, setUploadedName] = useState(null);
  const [uploadedMime, setUploadedMime] = useState(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const soundRef = useRef(null);

  const config = PET_CONFIG[petType] || PET_CONFIG.cat;

  const startRecording = async () => {
    try {
      const perm = await Audio.requestPermissionsAsync();
      if (!perm.granted) {
        return Alert.alert(
          "Permission Required",
          "Microphone access is needed.",
        );
      }

      await Audio.setAudioModeAsync({
        allowsRecordingIOS: true,
        playsInSilentModeIOS: true,
      });

      const { recording: rec } = await Audio.Recording.createAsync(
        Audio.RecordingOptionsPresets.HIGH_QUALITY,
      );
      setRecording(rec);
      setIsRecording(true);
      setResult(null);
      setMismatchNote(null);
    } catch (err) {
      Alert.alert("Error", err.message);
    }
  };

  const stopRecording = async () => {
    setIsRecording(false);
    await recording.stopAndUnloadAsync();
    const uri = recording.getURI();
    setRecording(null);
    // Don't auto-analyze — store URI for preview
    setRecordedUri(uri);
    setUploadedName(null);
    setUploadedMime(null);
  };

  const playPreview = async () => {
    if (!recordedUri) return;
    try {
      if (soundRef.current) {
        await soundRef.current.unloadAsync();
        soundRef.current = null;
      }
      await Audio.setAudioModeAsync({
        allowsRecordingIOS: false,
        playsInSilentModeIOS: true,
      });
      const { sound } = await Audio.Sound.createAsync({ uri: recordedUri });
      soundRef.current = sound;
      setIsPlaying(true);
      sound.setOnPlaybackStatusUpdate((status) => {
        if (status.didJustFinish) {
          setIsPlaying(false);
        }
      });
      await sound.playAsync();
    } catch (err) {
      Alert.alert("Playback Error", err.message);
      setIsPlaying(false);
    }
  };

  const stopPreview = async () => {
    if (soundRef.current) {
      await soundRef.current.stopAsync();
      setIsPlaying(false);
    }
  };

  const discardRecording = async () => {
    if (soundRef.current) {
      await soundRef.current.unloadAsync();
      soundRef.current = null;
    }
    setRecordedUri(null);
    setUploadedName(null);
    setUploadedMime(null);
    setIsPlaying(false);
  };

  const analyzeRecording = async () => {
    if (!recordedUri) return;
    if (soundRef.current) {
      await soundRef.current.unloadAsync();
      soundRef.current = null;
      setIsPlaying(false);
    }
    await sendAudio(recordedUri, uploadedName || 'recording.m4a', uploadedMime);
    setRecordedUri(null);
    setUploadedName(null);
    setUploadedMime(null);
  };

  const pickAudio = async () => {
    const res = await DocumentPicker.getDocumentAsync({ type: "audio/*" });
    if (!res.canceled && res.assets?.[0]) {
      setRecordedUri(res.assets[0].uri);
      setUploadedName(res.assets[0].name || null);
      setUploadedMime(res.assets[0].mimeType || null);
      setResult(null);
      setMismatchNote(null);
    }
  };

  const getAudioMimeType = (name = "") => {
    const lower = name.toLowerCase();
    if (lower.endsWith(".wav")) return "audio/wav";
    if (lower.endsWith(".mp3")) return "audio/mpeg";
    if (lower.endsWith(".ogg")) return "audio/ogg";
    if (lower.endsWith(".webm")) return "audio/webm";
    if (lower.endsWith(".aac")) return "audio/aac";
    if (lower.endsWith(".m4a") || lower.endsWith(".mp4")) return "audio/mp4";
    return "audio/mp4";
  };

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  const shouldRetryNetworkError = (err) => {
    const message = String(err?.message || "").toLowerCase();
    return message.includes("network error") || message.includes("timeout");
  };

  const sendAudio = async (uri, name = "recording.m4a", mimeType = null) => {
    if (loading) return;

    setLoading(true);
    setResult(null);
    setMismatchNote(null);
    try {
      const elapsed = Date.now() - lastUploadAtRef.current;
      const minGapMs = 1200;
      if (elapsed < minGapMs) {
        await sleep(minGapMs - elapsed);
      }

      const makeFormData = () => {
        const fd = new FormData();
        fd.append("audio", {
          uri,
          type: mimeType || getAudioMimeType(name),
          name,
        });
        if (petId) fd.append("pet_id", petId);
        return fd;
      };

      let response;
      let lastError;
      for (let attempt = 1; attempt <= 2; attempt += 1) {
        try {
          response = await config.detect(makeFormData());
          break;
        } catch (err) {
          lastError = err;
          if (attempt === 2 || !shouldRetryNetworkError(err)) break;
          await sleep(700);
        }
      }

      if (!response) throw lastError;

      // Handle audio_mismatch: backend returns 422 with structured payload.
      const responseData = response.data;
      if (responseData?.error === 'audio_mismatch') {
        const detected = responseData.detected_species || 'unknown';
        const expected = responseData.expected_species || petType;
        const friendlyMsg =
          detected === 'none'
            ? `No ${expected} sounds were detected in this recording. Please upload a clear audio clip of your ${expected}.`
            : `This audio sounds like a ${detected}, not a ${expected}. Please use audio from this section's pet type.`;
        setMismatchNote(friendlyMsg);
        Alert.alert('Wrong Audio Detected', friendlyMsg, [{ text: 'OK' }]);
        return;
      }

      setResult(responseData.prediction?.result || responseData);
    } catch (err) {
      // Axios throws for 4xx/5xx; check for audio_mismatch in error response.
      const errData = err?.response?.data;
      if (errData?.error === 'audio_mismatch') {
        const detected = errData.detected_species || 'unknown';
        const expected = errData.expected_species || petType;
        const friendlyMsg =
          detected === 'none'
            ? `No ${expected} sounds were detected in this recording. Please upload a clear audio clip of your ${expected}.`
            : `This audio sounds like a ${detected}, not a ${expected}. Please use audio from this section's pet type.`;
        setMismatchNote(friendlyMsg);
        Alert.alert('Wrong Audio Detected', friendlyMsg, [{ text: 'OK' }]);
      } else {
        Alert.alert('Error', err.message);
      }
    } finally {
      lastUploadAtRef.current = Date.now();
      setLoading(false);
    }
  };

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
            {isRecording ? "Stop Recording" : "Start Recording"}
          </Text>
        </TouchableOpacity>
        <Button
          title="📁 Upload Audio File"
          onPress={pickAudio}
          variant="secondary"
          disabled={loading || !!recordedUri}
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
          <Text style={styles.mismatchTitle}>Wrong Audio Detected</Text>
          <Text style={styles.mismatchBody}>{mismatchNote}</Text>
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
            Confidence: {(result.confidence * 100).toFixed(1)}%
          </Text>
          {result.advice && (
            <Text style={[styles.advice, { color: theme.text }]}>
              💡 {result.advice}
            </Text>
          )}

          {config.showBreakdown && result.all_emotions && (
            <>
              <Text style={[styles.chartTitle, { color: theme.text }]}>
                Emotion Breakdown
              </Text>
              {Object.entries(result.all_emotions)
                .sort(([, a], [, b]) => b - a)
                .map(([emotion, score]) => (
                  <View key={emotion} style={styles.barRow}>
                    <Text
                      style={[styles.barLabel, { color: theme.textSecondary }]}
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
  barLabel: { width: 70, fontSize: 12 },
  barTrack: { flex: 1, height: 8, borderRadius: 4, overflow: "hidden" },
  barFill: { height: "100%", borderRadius: 4 },
  barPct: { width: 36, textAlign: "right", fontSize: 11 },
});
