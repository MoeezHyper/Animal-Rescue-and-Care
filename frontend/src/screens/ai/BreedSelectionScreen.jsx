import React from "react";
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  TouchableOpacity,
} from "react-native";
import { useTheme } from "../../context/ThemeContext";
import { Card } from "../../components/Card";

export default function BreedSelectionScreen({ navigation, route }) {
  const { theme } = useTheme();
  const passParams = route?.params || {};

  const PET_OPTIONS = [
    {
      key: "cat",
      emoji: "🐱",
      title: "Cat Breed Detection",
      subtitle: "Upload or capture a photo of your cat to identify its breed",
      route: "BreedDetectionCat",
      color: "#dbeafe",
    },
    {
      key: "dog",
      emoji: "🐶",
      title: "Dog Breed Detection",
      subtitle: "Upload or capture a photo of your dog to identify its breed",
      route: "BreedDetectionDog",
      color: "#fde68a",
    },
  ];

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
          🐾 Select Pet Type
        </Text>
        <Text style={[styles.subtitle, { color: theme.textSecondary }]}>
          Choose cat or dog to open its dedicated breed detection screen
        </Text>
      </View>

      {PET_OPTIONS.map((pet) => (
        <TouchableOpacity
          key={pet.key}
          onPress={() => navigation.navigate(pet.route, passParams)}
          activeOpacity={0.85}
        >
          <Card style={[styles.petCard, { backgroundColor: pet.color }]}>
            <Text style={styles.petEmoji}>{pet.emoji}</Text>
            <View style={styles.petContent}>
              <Text style={styles.petTitle}>{pet.title}</Text>
              <Text style={styles.petSubtitle}>{pet.subtitle}</Text>
            </View>
            <Text style={styles.arrow}>→</Text>
          </Card>
        </TouchableOpacity>
      ))}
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
  petCard: {
    flexDirection: "row",
    alignItems: "center",
    marginBottom: 12,
    borderWidth: 0,
  },
  petEmoji: { fontSize: 34, marginRight: 12 },
  petContent: { flex: 1 },
  petTitle: { fontSize: 16, fontWeight: "700", color: "#0f172a" },
  petSubtitle: { fontSize: 12, marginTop: 4, color: "#334155" },
  arrow: { fontSize: 20, color: "#64748b", marginLeft: 8 },
});
