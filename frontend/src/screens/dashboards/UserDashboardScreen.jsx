import React, { useEffect, useState } from "react";
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  TouchableOpacity,
  RefreshControl,
} from "react-native";
import { useTheme } from "../../context/ThemeContext";
import { useAuth } from "../../context/AuthContext";
import { petApi, vaccinationApi, appointmentApi } from "../../api/index";
import { Card } from "../../components/Card";

export default function UserDashboardScreen({ navigation }) {
  const { theme } = useTheme();
  const { user, logout } = useAuth();
  const [pets, setPets] = useState([]);
  const [upcoming, setUpcoming] = useState([]);
  const [refreshing, setRefreshing] = useState(false);

  useEffect(() => {
    loadData();
  }, []);

  const loadData = async () => {
    try {
      const [petsRes, vaccRes] = await Promise.all([
        petApi.getAll(),
        vaccinationApi.getUpcoming(),
      ]);
      setPets(petsRes.data.pets || []);
      setUpcoming(vaccRes.data.vaccinations || []);
    } catch (e) {}
  };

  const onRefresh = async () => {
    setRefreshing(true);
    await loadData();
    setRefreshing(false);
  };

  const QUICK_ACTIONS = [
    { emoji: "🐾", label: "Pet Health", screen: "PetHealth" },
    { emoji: "😺", label: "Emotion AI", screen: "EmotionDetection" },
    { emoji: "👁️", label: "Eye Scan", screen: "EyeDisease" },
    { emoji: "🐶", label: "Breed ID", screen: "BreedDetection" },
    { emoji: "🥗", label: "Nutrition", screen: "Nutrition" },
    { emoji: "📄", label: "Records", screen: "MedicalRecords" },
    { emoji: "📍", label: "Report", screen: "StreetReport" },
    { emoji: "🩺", label: "Book Vet", screen: "Appointments" },
    { emoji: "💉", label: "Vaccines", screen: "Vaccination" },
    { emoji: "🏠", label: "Adoption", screen: "Adoption" },
    { emoji: "💰", label: "Donate", screen: "Donation" },
  ];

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
      {/* Header */}
      <View style={styles.header}>
        <View>
          <Text style={[styles.greeting, { color: theme.textSecondary }]}>
            Hello,
          </Text>
          <Text style={[styles.name, { color: theme.text }]}>
            {user?.user_metadata?.full_name ||
              user?.user_metadata?.name ||
              user?.name ||
              "Friend"}{" "}
            👋
          </Text>
        </View>
      </View>

      {/* Stats Row */}
      <View style={styles.statsRow}>
        <Card style={styles.statCard}>
          <Text style={styles.statEmoji}>🐾</Text>
          <Text style={[styles.statNum, { color: theme.text }]}>
            {pets.length}
          </Text>
          <Text style={[styles.statLabel, { color: theme.textSecondary }]}>
            My Pets
          </Text>
        </Card>
        <Card style={styles.statCard}>
          <Text style={styles.statEmoji}>💉</Text>
          <Text style={[styles.statNum, { color: theme.text }]}>
            {upcoming.length}
          </Text>
          <Text style={[styles.statLabel, { color: theme.textSecondary }]}>
            Due Vaccines
          </Text>
        </Card>
        <Card style={styles.statCard}>
          <Text style={styles.statEmoji}>🏠</Text>
          <Text style={[styles.statNum, { color: theme.text }]}>Active</Text>
          <Text style={[styles.statLabel, { color: theme.textSecondary }]}>
            Adoptions
          </Text>
        </Card>
      </View>

      {/* Quick Actions */}
      <Text style={[styles.sectionTitle, { color: theme.text }]}>
        Quick Actions
      </Text>
      <View style={styles.grid}>
        {QUICK_ACTIONS.map((action, i) => (
          <View key={i} style={styles.gridItem}>
            <TouchableOpacity
              onPress={() => navigation.navigate(action.screen)}
              style={styles.actionBtn}
              activeOpacity={0.8}
            >
              <Text style={styles.actionEmoji}>{action.emoji}</Text>
              <Text style={[styles.actionLabel, { color: "#0f172a" }]}>
                {action.label}
              </Text>
            </TouchableOpacity>
          </View>
        ))}
      </View>

      {/* My Pets */}
      {pets.length > 0 && (
        <>
          <Text style={[styles.sectionTitle, { color: theme.text }]}>
            My Pets
          </Text>
          {pets.slice(0, 3).map((pet) => (
            <TouchableOpacity
              key={pet.id}
              onPress={() =>
                navigation.navigate("PetDetail", {
                  petId: pet.id,
                  petName: pet.name,
                  petSpecies: pet.species,
                  petBreed: pet.breed,
                })
              }
              activeOpacity={0.8}
            >
              <Card style={styles.petCard}>
                <Text style={styles.petEmoji}>
                  {pet.species === "Cat" ? "🐱" : "🐶"}
                </Text>
                <View style={{ flex: 1 }}>
                  <Text style={[styles.petName, { color: theme.text }]}>
                    {pet.name}
                  </Text>
                  <Text style={[styles.petInfo, { color: theme.textSecondary }]}>
                    {pet.breed || "Unknown Breed"} · {pet.age_years}y · {pet.gender}
                  </Text>
                </View>
              </Card>
            </TouchableOpacity>
          ))}
        </>
      )}

      {/* Upcoming Vaccinations */}
      {upcoming.length > 0 && (
        <>
          <Text style={[styles.sectionTitle, { color: theme.text }]}>
            ⚠️ Upcoming Vaccinations
          </Text>
          {upcoming.slice(0, 3).map((v) => (
            <Card
              key={v.id}
              style={[styles.vaccCard, { borderLeftColor: theme.warning }]}
            >
              <Text style={[styles.vaccName, { color: theme.text }]}>
                {v.vaccine_name}
              </Text>
              <Text style={[styles.vaccDate, { color: theme.warning }]}>
                Due: {v.next_due_date}
              </Text>
            </Card>
          ))}
        </>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { padding: 20, paddingTop: 60, paddingBottom: 40 },
  header: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: 24,
  },
  greeting: { fontSize: 14 },
  name: { fontSize: 24, fontWeight: "800" },
  statsRow: { flexDirection: "row", gap: 10, marginBottom: 24 },
  statCard: { flex: 1, alignItems: "center", paddingVertical: 16 },
  statEmoji: { fontSize: 22, marginBottom: 4 },
  statNum: { fontSize: 20, fontWeight: "800" },
  statLabel: { fontSize: 11, marginTop: 2 },
  sectionTitle: {
    fontSize: 17,
    fontWeight: "700",
    marginBottom: 12,
    marginTop: 4,
  },
  grid: {
    flexDirection: "row",
    flexWrap: "wrap",
    marginHorizontal: -6,
    marginBottom: 20,
  },
  gridItem: {
    width: "33.33%",
    paddingHorizontal: 6,
    marginBottom: 12,
    alignItems: "center",
  },
  actionBtn: {
    paddingVertical: 10,
    paddingHorizontal: 4,
    borderRadius: 16,
    alignItems: "center",
    justifyContent: "center",
    width: "90%",
    aspectRatio: 1,
    backgroundColor: "#fff",
  },
  actionEmoji: { fontSize: 30, marginBottom: 4 },
  actionLabel: { fontSize: 12, fontWeight: "700", textAlign: "center" },
  petCard: { flexDirection: "row", alignItems: "center", gap: 12 },
  petEmoji: { fontSize: 32 },
  petName: { fontSize: 16, fontWeight: "700" },
  petInfo: { fontSize: 12, marginTop: 2 },
  vaccCard: { borderLeftWidth: 4, paddingLeft: 12 },
  vaccName: { fontSize: 15, fontWeight: "600" },
  vaccDate: { fontSize: 12, fontWeight: "600", marginTop: 2 },
});
