import React, { useState, useRef } from "react";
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

export default function EmotionDetectionScreen({ navigation }) {
  const { theme } = useTheme();
  const [recording, setRecording] = useState(null);
  const [result, setResult] = useState(null);
  const [loading, setLoading] = useState(false);
  const [isRecording, setIsRecording] = useState(false);

  const startRecording = async () => {
    try {
      const perm = await Audio.requestPermissionsAsync();
      if (!perm.granted)
        return Alert.alert(
          "Permission Required",
          "Microphone access is needed.",
        );
      await Audio.setAudioModeAsync({
        allowsRecordingIOS: true,
        playsInSilentModeIOS: true,
      });
      const { recording: rec } = await Audio.Recording.createAsync(
        Audio.RecordingOptionsPresets.HIGH_QUALITY,
      );
      setRecording(rec);
      setIsRecording(true);
    } catch (err) {
      Alert.alert("Error", err.message);
    }
  };

  const stopRecording = async () => {
    setIsRecording(false);
    await recording.stopAndUnloadAsync();
    const uri = recording.getURI();
    setRecording(null);
    await sendAudio(uri);
  };

  const pickAudio = async () => {
    const res = await DocumentPicker.getDocumentAsync({ type: "audio/*" });
    if (!res.canceled && res.assets?.[0]) {
      await sendAudio(
        res.assets[0].uri,
        res.assets[0].name,
        res.assets[0].mimeType,
      );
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

  const sendAudio = async (uri, name = "recording.m4a", mimeType = null) => {
    setLoading(true);
    setResult(null);
    try {
      const formData = new FormData();
      formData.append("audio", {
        uri,
        type: mimeType || getAudioMimeType(name),
        name,
      });
      const response = await aiApi.detectEmotion(formData);
      setResult(response.data.prediction?.result || response.data);
    } catch (err) {
      Alert.alert("Error", err.message);
    } finally {
      setLoading(false);
    }
  };

  const EMOTION_COLORS = {
    Angry: "#ef4444",
    Defense: "#f59e0b",
    Distressed: "#8b5cf6",
    Fighting: "#dc2626",
    Happy: "#22c55e",
  };

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: theme.background }}
      contentContainerStyle={styles.container}
    >
      {/* Header */}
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
          🎙️ Pet Emotion Detection
        </Text>
        <Text style={[styles.subtitle, { color: theme.textSecondary }]}>
          Record or upload your pet's sound to detect their emotion using AI
        </Text>
      </View>

      {/* Controls */}
      <Card style={styles.controlCard}>
        <Text style={[styles.cardTitle, { color: theme.text }]}>
          Capture Audio
        </Text>
        <TouchableOpacity
          onPress={isRecording ? stopRecording : startRecording}
          style={[
            styles.recordBtn,
            { backgroundColor: isRecording ? theme.error : theme.primary },
          ]}
          activeOpacity={0.8}
        >
          <Text style={styles.recordBtnText}>
            {isRecording ? "⏹ Stop Recording" : "🎙️ Start Recording"}
          </Text>
        </TouchableOpacity>
        <Button
          title="📁 Upload Audio File"
          onPress={pickAudio}
          variant="secondary"
          style={{ marginTop: 10 }}
        />
      </Card>

      {/* Loading */}
      {loading && (
        <Card style={styles.loadingCard}>
          <ActivityIndicator size="large" color={theme.primary} />
          <Text style={[styles.loadingText, { color: theme.textSecondary }]}>
            Analyzing pet emotions...
          </Text>
        </Card>
      )}

      {/* Result */}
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

          {/* Mini bar chart */}
          {result.all_emotions && (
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
  loadingCard: { alignItems: "center", paddingVertical: 30, marginBottom: 16 },
  loadingText: { marginTop: 12, fontSize: 14 },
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
