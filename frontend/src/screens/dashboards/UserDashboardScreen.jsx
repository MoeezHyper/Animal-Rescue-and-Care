import React, { useState, useCallback } from "react";
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  TouchableOpacity,
  RefreshControl,
} from "react-native";
import { useFocusEffect } from "@react-navigation/native";
import { useTheme } from "../../context/ThemeContext";
import { useAuth } from "../../context/AuthContext";
import { petApi, vaccinationApi, appointmentApi } from "../../api/index";
import { Card } from "../../components/Card";
import { Badge } from "../../components/Badge";
import { formatDateTime, relativeLabel } from "../../utils/appointmentFormat";
import { syncAppointmentReminders } from "../../utils/appointmentReminders";

export default function UserDashboardScreen({ navigation }) {
  const { theme } = useTheme();
  const { user, logout } = useAuth();
  const [pets, setPets] = useState([]);
  const [upcoming, setUpcoming] = useState([]);
  const [soonAppts, setSoonAppts] = useState([]);
  const [refreshing, setRefreshing] = useState(false);

  // Upcoming vet appointments in the next 48h (+ resync local reminders)
  const loadAppointments = async () => {
    try {
      const res = await appointmentApi.getAll({ scope: "upcoming" });
      const list = res.data.appointments || [];
      syncAppointmentReminders(list, user?.id);
      const now = Date.now();
      setSoonAppts(list.filter((a) => {
        const t = new Date(a.appointment_date).getTime();
        return t > now && t - now <= 48 * 3600 * 1000;
      }));
    } catch (e) {}
  };

  useFocusEffect(
    useCallback(() => {
      loadData();
    }, [])
  );

  const loadData = async () => {
    loadAppointments();
    try {
      const [petsRes, vaccRes] = await Promise.allSettled([
        petApi.getAll(),
        vaccinationApi.getUpcoming(),
      ]);
      if (petsRes.status === "fulfilled") {
        setPets(petsRes.value.data.pets || []);
      }
      if (vaccRes.status === "fulfilled") {
        setUpcoming(vaccRes.value.data.vaccinations || []);
      }
    } catch (e) {}
  };

  const onRefresh = async () => {
    setRefreshing(true);
    await loadData();
    setRefreshing(false);
  };

  const QUICK_ACTIONS = [
    { emoji: "🐾", label: "Pet Health", screen: "PetHealth" },
    { emoji: "😺", label: "Emotion Detection", screen: "EmotionDetection" },
    { emoji: "👁️", label: "Eye Disease Detection", screen: "EyeDisease" },
    { emoji: "🐶", label: "Breed Detection", screen: "BreedDetection" },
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
        <TouchableOpacity
          onPress={() => navigation.navigate("PetHealth")}
          activeOpacity={0.8}
          style={{ flex: 1 }}
        >
          <Card style={styles.statCard}>
            <Text style={[styles.statEmoji, { color: theme.primary }]}>✦</Text>
            <Text style={[styles.statNum, { color: theme.text }]}>
              {pets.length}
            </Text>
            <Text style={[styles.statLabel, { color: theme.textSecondary }]}>
              My Pets
            </Text>
          </Card>
        </TouchableOpacity>
        <View style={{ flex: 1 }}>
          <Card style={styles.statCard}>
            <Text style={styles.statEmoji}>💉</Text>
            <Text style={[styles.statNum, { color: theme.text }]}>
              {upcoming.length}
            </Text>
            <Text style={[styles.statLabel, { color: theme.textSecondary }]}>
              Due Vaccines
            </Text>
          </Card>
        </View>
        <View style={{ flex: 1 }}>
          <Card style={styles.statCard}>
            <Text style={styles.statEmoji}>🏠</Text>
            <Text style={[styles.statNum, { color: theme.text }]}>Active</Text>
            <Text style={[styles.statLabel, { color: theme.textSecondary }]}>
              Adoptions
            </Text>
          </Card>
        </View>
      </View>

      {/* Upcoming appointment reminder (next 48h) */}
      {soonAppts.map((a) => (
        <TouchableOpacity
          key={a.id}
          activeOpacity={0.85}
          onPress={() => navigation.navigate("AppointmentDetail", { appointmentId: a.id, appointment: a })}
        >
          <Card style={{ borderLeftWidth: 4, borderLeftColor: theme.accent, marginBottom: 12 }}>
            <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
              <Text style={{ fontSize: 13, fontWeight: "700", color: theme.accent }}>
                🔔 Upcoming appointment · {relativeLabel(a.appointment_date)}
              </Text>
              <Badge status={a.status} />
            </View>
            <Text style={{ fontSize: 15, fontWeight: "700", color: theme.text, marginTop: 6 }}>
              🐾 {a.pets?.name || "Your pet"} with Dr. {a.vet?.name || "—"}
            </Text>
            <Text style={{ fontSize: 13, color: theme.textSecondary, marginTop: 2 }}>
              {formatDateTime(a.appointment_date)}
            </Text>
          </Card>
        </TouchableOpacity>
      ))}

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
  vaccCard: { borderLeftWidth: 4, paddingLeft: 12 },
  vaccName: { fontSize: 15, fontWeight: "600" },
  vaccDate: { fontSize: 12, fontWeight: "600", marginTop: 2 },
});
