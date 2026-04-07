import React, { useEffect, useState } from "react";
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  TouchableOpacity,
  RefreshControl,
} from "react-native";
import { useTheme } from "../context/ThemeContext";
import { petApi, aiApi } from "../api/index";
import { Card } from "../components/Card";
import { Button } from "../components/Button";

export default function PetHealthDashboardScreen({ navigation }) {
  const { theme } = useTheme();
  const [pets, setPets] = useState([]);
  const [history, setHistory] = useState([]);
  const [refreshing, setRefreshing] = useState(false);

  useEffect(() => {
    load();
  }, []);

  const load = async () => {
    try {
      const [petsRes, histRes] = await Promise.all([
        petApi.getAll(),
        aiApi.getHistory({}),
      ]);
      setPets(petsRes.data.pets || []);
      setHistory(histRes.data.predictions || []);
    } catch (e) {}
  };

  const onRefresh = async () => {
    setRefreshing(true);
    await load();
    setRefreshing(false);
  };

  const AI_MODULES = [
    {
      emoji: "😺",
      label: "Emotion Detection",
      screen: "EmotionDetection",
      desc: "Analyze pet sounds",
      color: "#dbeafe",
    },
    {
      emoji: "👁️",
      label: "Eye Disease Scan",
      screen: "EyeDisease",
      desc: "Detect eye conditions",
      color: "#ede9fe",
    },
    {
      emoji: "🐶",
      label: "Breed Identification",
      screen: "BreedDetection",
      desc: "Identify your pet's breed",
      color: "#fef3c7",
    },
  ];

  const getTypeIcon = (type) =>
    ({
      emotion: "😺",
      emotion_cat: "🐱",
      emotion_dog: "🐶",
      eye_disease: "👁️",
      breed: "🐶",
    })[type] || "🤖";

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: theme.background }}
      contentContainerStyle={styles.container}
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          onRefresh={onRefresh}
          tintColor={theme.primary}
        />
      }
    >
      <TouchableOpacity onPress={() => navigation.goBack()}>
        <Text style={[styles.back, { color: theme.primary }]}>← Back</Text>
      </TouchableOpacity>
      <Text style={[styles.title, { color: theme.text }]}>
        🐾 Pet Health Dashboard
      </Text>
      <Text style={[styles.subtitle, { color: theme.textSecondary }]}>
        Your centralized hub for AI-powered pet health monitoring
      </Text>

      {/* Summary Stats */}
      <View style={styles.statsRow}>
        <Card style={styles.statCard}>
          <Text style={styles.emoji}>🐾</Text>
          <Text style={[styles.statNum, { color: theme.text }]}>
            {pets.length}
          </Text>
          <Text style={[styles.statLabel, { color: theme.textSecondary }]}>
            Pets
          </Text>
        </Card>
        <Card style={styles.statCard}>
          <Text style={styles.emoji}>🤖</Text>
          <Text style={[styles.statNum, { color: theme.text }]}>
            {history.length}
          </Text>
          <Text style={[styles.statLabel, { color: theme.textSecondary }]}>
            AI Scans
          </Text>
        </Card>
        <Card style={styles.statCard}>
          <Text style={styles.emoji}>✅</Text>
          <Text style={[styles.statNum, { color: theme.text }]}>
            {history.filter((h) => h.confidence >= 80).length}
          </Text>
          <Text style={[styles.statLabel, { color: theme.textSecondary }]}>
            High Conf.
          </Text>
        </Card>
      </View>

      {/* My Pets */}
      <Text style={[styles.sectionTitle, { color: theme.text }]}>My Pets</Text>
      {pets.length === 0 ? (
        <Card style={styles.emptyCard}>
          <Text style={[styles.emptyText, { color: theme.textSecondary }]}>
            No pets yet. Add pets from the main dashboard.
          </Text>
        </Card>
      ) : (
        <ScrollView horizontal showsHorizontalScrollIndicator={false}>
          {pets.map((pet) => (
            <Card key={pet.id} style={styles.petCard}>
              <Text style={styles.petEmoji}>
                {pet.species === "Cat" ? "🐱" : "🐶"}
              </Text>
              <Text style={[styles.petName, { color: theme.text }]}>
                {pet.name}
              </Text>
              <Text style={[styles.petBreed, { color: theme.textSecondary }]}>
                {pet.breed}
              </Text>
              <Text style={[styles.petAge, { color: theme.textSecondary }]}>
                {pet.age_years}yr · {pet.weight_kg}kg
              </Text>
            </Card>
          ))}
        </ScrollView>
      )}

      {/* AI Modules */}
      <Text style={[styles.sectionTitle, { color: theme.text }]}>
        AI Health Modules
      </Text>
      {AI_MODULES.map((mod, i) => (
        <TouchableOpacity
          key={i}
          onPress={() => navigation.navigate(mod.screen)}
          activeOpacity={0.8}
        >
          <Card style={[styles.moduleCard, { backgroundColor: mod.color }]}>
            <Text style={styles.moduleEmoji}>{mod.emoji}</Text>
            <View style={{ flex: 1 }}>
              <Text style={[styles.moduleName, { color: "#0f172a" }]}>
                {mod.label}
              </Text>
              <Text style={[styles.moduleDesc, { color: "#334155" }]}>
                {mod.desc}
              </Text>
            </View>
            <Text style={{ color: "#64748b", fontSize: 18 }}>→</Text>
          </Card>
        </TouchableOpacity>
      ))}

      {/* AI History */}
      <Text style={[styles.sectionTitle, { color: theme.text }]}>
        Recent AI Predictions
      </Text>
      {history.length === 0 ? (
        <Card style={styles.emptyCard}>
          <Text style={[styles.emptyText, { color: theme.textSecondary }]}>
            No AI predictions yet. Try an AI module above!
          </Text>
        </Card>
      ) : (
        history.slice(0, 5).map((h, i) => (
          <Card key={i} style={styles.histCard}>
            <Text style={styles.histEmoji}>
              {getTypeIcon(h.prediction_type)}
            </Text>
            <View style={{ flex: 1 }}>
              <Text style={[styles.histType, { color: theme.text }]}>
                {h.prediction_type.replace("_", " ").toUpperCase()}
              </Text>
              <Text style={[styles.histResult, { color: theme.textSecondary }]}>
                {h.result?.emotion ||
                  h.result?.disease ||
                  h.result?.breed ||
                  "See result"}
              </Text>
            </View>
            <View
              style={[
                styles.confBadge,
                { backgroundColor: h.confidence >= 80 ? "#d1fae5" : "#fef3c7" },
              ]}
            >
              <Text
                style={[
                  styles.confText,
                  { color: h.confidence >= 80 ? "#065f46" : "#92400e" },
                ]}
              >
                {h.confidence?.toFixed(0)}%
              </Text>
            </View>
          </Card>
        ))
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { padding: 20, paddingTop: 60, paddingBottom: 40 },
  back: { fontSize: 15, fontWeight: "600", marginBottom: 12 },
  title: { fontSize: 24, fontWeight: "800", marginBottom: 6 },
  subtitle: { fontSize: 13, lineHeight: 20, marginBottom: 20 },
  statsRow: { flexDirection: "row", gap: 10, marginBottom: 20 },
  statCard: { flex: 1, alignItems: "center", paddingVertical: 16 },
  emoji: { fontSize: 22, marginBottom: 4 },
  statNum: { fontSize: 20, fontWeight: "800" },
  statLabel: { fontSize: 11, marginTop: 2 },
  sectionTitle: {
    fontSize: 17,
    fontWeight: "700",
    marginBottom: 12,
    marginTop: 8,
  },
  petCard: { width: 130, marginRight: 10, alignItems: "center" },
  petEmoji: { fontSize: 40, marginBottom: 6 },
  petName: { fontSize: 15, fontWeight: "700" },
  petBreed: { fontSize: 11, marginTop: 2 },
  petAge: { fontSize: 11, marginTop: 2 },
  moduleCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
    marginBottom: 10,
    borderWidth: 0,
  },
  moduleEmoji: { fontSize: 32 },
  moduleName: { fontSize: 15, fontWeight: "700" },
  moduleDesc: { fontSize: 12, marginTop: 2 },
  emptyCard: { alignItems: "center", padding: 20 },
  emptyText: { fontSize: 13, textAlign: "center" },
  histCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    marginBottom: 8,
  },
  histEmoji: { fontSize: 26 },
  histType: { fontSize: 13, fontWeight: "700" },
  histResult: { fontSize: 12, marginTop: 2 },
  confBadge: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: 20 },
  confText: { fontSize: 12, fontWeight: "700" },
});
