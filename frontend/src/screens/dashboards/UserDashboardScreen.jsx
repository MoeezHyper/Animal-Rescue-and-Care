import React, { useState, useCallback, useEffect, useRef } from "react";
import { View, Text, StyleSheet, Pressable } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useFocusEffect } from "@react-navigation/native";
import { useTheme } from "../../context/ThemeContext";
import { useAuth } from "../../context/AuthContext";
import { petApi, vaccinationApi, appointmentApi } from "../../api/index";
import { formatDateTime, relativeLabel } from "../../utils/appointmentFormat";
import { syncAppointmentReminders } from "../../utils/appointmentReminders";
import { syncVaccineReminders } from "../../utils/vaccineReminders";
import { formatYmd, dueLabel } from "../../utils/vaccineFormat";
import { getErrorMessage } from "../../api/axiosClient";
import {
  Screen,
  Card,
  Badge,
  StatCard,
  SectionTitle,
  ErrorState,
  Skeleton,
  PawIcon,
  FadeInView,
} from "../../ui";
import { DashboardHero, QuickActionTile, VaccineBadge, greetingFor } from "./DashboardKit";

// Icons + pastel per feature (tone follows the meaning table in UI_GUIDE §1.2).
const QUICK_ACTIONS = [
  { icon: "heart-circle-outline", tone: "mint", label: "Pet Health", screen: "PetHealth" },
  { icon: "happy-outline", tone: "lavender", label: "Emotion Detection", screen: "EmotionDetection" },
  { icon: "eye-outline", tone: "lavender", label: "Eye Disease Detection", screen: "EyeDisease" },
  { icon: "dog", family: "mci", tone: "lavender", label: "Breed Detection", screen: "BreedDetection" },
  { icon: "nutrition-outline", tone: "peach", label: "Nutrition", screen: "Nutrition" },
  { icon: "document-text-outline", tone: "sky", label: "Records", screen: "MedicalRecords" },
  { icon: "megaphone-outline", tone: "rose", label: "Report", screen: "StreetReport" },
  { icon: "stethoscope", family: "mci", tone: "sky", label: "Book Vet", screen: "Appointments" },
  { icon: "needle", family: "mci", tone: "butter", label: "Vaccines", screen: "Vaccination" },
  { icon: "home-outline", tone: "rose", label: "Adoption", screen: "Adoption" },
  { icon: "gift-outline", tone: "peach", label: "Donate", screen: "Donation" },
];

export default function UserDashboardScreen({ navigation }) {
  const { theme, type, radius } = useTheme();
  const { user } = useAuth();
  const userId = user?.id;
  const [pets, setPets] = useState([]);
  const [upcoming, setUpcoming] = useState([]);
  const [soonAppts, setSoonAppts] = useState([]);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState(null);
  // UI only: stat tiles mount after the first load so their count-up runs
  // on real numbers.
  const [loaded, setLoaded] = useState(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Upcoming vet appointments in the next 48h (+ resync local reminders)
  const loadAppointments = useCallback(async () => {
    try {
      const res = await appointmentApi.getAll({ scope: "upcoming" });
      const list = res?.data?.appointments || [];
      syncAppointmentReminders(list, userId);
      if (!mountedRef.current) return;
      const now = Date.now();
      setSoonAppts(list.filter((a) => {
        const t = new Date(a.appointment_date).getTime();
        return t > now && t - now <= 48 * 3600 * 1000;
      }));
    } catch (e) {
      // Optional banner — the rest of the dashboard still works without it.
    }
  }, [userId]);

  const loadData = useCallback(async () => {
    const apptsDone = loadAppointments();
    try {
      const [petsRes, vaccRes] = await Promise.allSettled([
        petApi.getAll(),
        vaccinationApi.getUpcoming(),
      ]);
      if (!mountedRef.current) return;
      if (petsRes.status === "fulfilled") {
        setPets(petsRes.value?.data?.pets || []);
        setLoadError(null);
      } else {
        setLoadError(getErrorMessage(petsRes.reason, "Couldn't load your dashboard."));
      }
      if (vaccRes.status === "fulfilled") {
        // Overdue + due within 30 days + core vaccines never started, all pets.
        const due = vaccRes.value?.data?.vaccinations || [];
        setUpcoming(due);
        syncVaccineReminders(due, userId);
      }
    } catch (e) {
      if (mountedRef.current) setLoadError(getErrorMessage(e, "Couldn't load your dashboard."));
    }
    await apptsDone;
  }, [loadAppointments, userId]);

  useFocusEffect(
    useCallback(() => {
      loadData().finally(() => {
        if (mountedRef.current) setLoaded(true);
      });
    }, [loadData])
  );

  const onRefresh = async () => {
    if (refreshing) return;
    setRefreshing(true);
    try {
      await loadData();
    } finally {
      if (mountedRef.current) setRefreshing(false);
    }
  };

  const displayName =
    user?.user_metadata?.full_name ||
    user?.user_metadata?.name ||
    user?.name ||
    "Friend";
  const greeting = greetingFor();
  const hasOverdue = upcoming.some((v) => v.status === "overdue");
  const vaccTone = hasOverdue ? "rose" : "butter";
  const vp = theme.pastel[vaccTone];
  const sky = theme.pastel.sky;

  return (
    <Screen refreshing={refreshing} onRefresh={onRefresh} pattern>
      <DashboardHero
        kicker={`${greeting.text} ${greeting.emoji}`}
        title={`${displayName} 👋`}
        subtitle="Let's keep every tail wagging today."
        mascot="dog"
      />

      {loadError ? (
        <ErrorState compact message={loadError} onRetry={onRefresh} retrying={refreshing} />
      ) : null}

      {/* Stats Row */}
      {loaded ? (
        <View style={styles.statsRow}>
          <StatCard
            value={pets.length}
            label="My Pets"
            icon="paw"
            tone="mint"
            countUp
            index={0}
            onPress={() => navigation.navigate("PetHealth")}
          />
          <StatCard
            value={upcoming.length}
            label="Due Vaccines"
            icon={hasOverdue ? "alert-circle" : "medkit"}
            tone={vaccTone}
            countUp
            index={1}
            onPress={() => navigation.navigate("Vaccination")}
          />
          <StatCard value="Active" label="Adoptions" icon="heart" tone="lavender" index={2} />
        </View>
      ) : (
        <View style={styles.statsRow}>
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} height={112} radius={radius.lg} style={styles.statSkeleton} />
          ))}
        </View>
      )}

      {/* Reminders: appointments in the next 48h + vaccines due */}
      {(soonAppts.length > 0 || upcoming.length > 0) && (
        <SectionTitle title="Reminders" subtitle="Don't miss these" icon="notifications-outline" />
      )}

      {soonAppts.map((a, i) => (
        <Card
          key={a.id}
          tint="sky"
          index={i}
          onPress={() => navigation.navigate("AppointmentDetail", { appointmentId: a.id, appointment: a })}
          accessibilityLabel={`Upcoming appointment for ${a.pets?.name || "your pet"}, ${relativeLabel(a.appointment_date)}`}
        >
          <View style={styles.reminderRow}>
            <View style={[styles.reminderIcon, { backgroundColor: theme.surface, borderRadius: radius.md }]}>
              <Ionicons name="calendar" size={22} color={sky.fg} />
            </View>
            <View style={styles.flex}>
              <Text style={[type.caption, { color: sky.fg }]} numberOfLines={1}>
                Upcoming appointment · {relativeLabel(a.appointment_date)}
              </Text>
              <Text style={[type.title, { color: theme.text }]} numberOfLines={2}>
                {a.pets?.name || "Your pet"} with Dr. {a.vet?.name || "—"}
              </Text>
              <Text style={[type.small, { color: theme.textSecondary }]}>
                {formatDateTime(a.appointment_date)}
              </Text>
            </View>
            <Badge status={a.status} size="sm" />
          </View>
        </Card>
      ))}

      {/* Vaccines due (Module 10): overdue, due within 30 days, never started */}
      {upcoming.length > 0 && (
        <FadeInView index={soonAppts.length}>
          <Card tint={vaccTone}>
            <View style={styles.vaccHeader}>
              <View style={[styles.reminderIconSm, { backgroundColor: theme.surface, borderRadius: radius.sm }]}>
                <Ionicons name={hasOverdue ? "alert-circle" : "medkit"} size={18} color={vp.fg} />
              </View>
              <Text style={[type.title, styles.flex, { color: theme.text }]}>Vaccines due</Text>
              <Pressable
                onPress={() => navigation.navigate("Vaccination")}
                hitSlop={8}
                accessibilityRole="button"
                accessibilityLabel="View all vaccines"
                style={({ pressed }) => [
                  styles.viewAll,
                  { backgroundColor: theme.surface, opacity: pressed ? 0.7 : 1 },
                ]}
              >
                <Text style={[type.caption, { color: vp.fg }]}>View all</Text>
                <Ionicons name="chevron-forward" size={13} color={vp.fg} />
              </Pressable>
            </View>
            {upcoming.slice(0, 3).map((v) => (
              <Pressable
                key={v.id}
                onPress={() => navigation.navigate("Vaccination", { petId: v.pet_id, petName: v.pet_name })}
                accessibilityRole="button"
                accessibilityLabel={`${v.pet_name || v.pets?.name} ${v.vaccine_name}`}
                style={({ pressed }) => [
                  styles.vaccRow,
                  { backgroundColor: theme.surface, borderRadius: radius.md, opacity: pressed ? 0.75 : 1 },
                ]}
              >
                <PawIcon size={16} color={vp.fg} />
                <View style={styles.flex}>
                  <Text style={[type.bodyStrong, { color: theme.text }]} numberOfLines={1}>
                    {v.pet_name || v.pets?.name} · {v.vaccine_name}
                  </Text>
                  <Text style={[type.caption, { color: theme.textSecondary }]}>
                    {v.next_due_date
                      ? `${formatYmd(v.next_due_date)} · ${dueLabel(v.days_until)}`
                      : "No record yet — start now"}
                  </Text>
                </View>
                <VaccineBadge status={v.status} />
              </Pressable>
            ))}
            {upcoming.length > 3 && (
              <Text style={[type.caption, styles.more, { color: vp.fg }]}>
                + {upcoming.length - 3} more
              </Text>
            )}
          </Card>
        </FadeInView>
      )}

      {loaded && !loadError && pets.length > 0 && upcoming.length === 0 && soonAppts.length === 0 ? (
        <FadeInView>
          <Card tint="mint" elevated={false} style={styles.caughtUp}>
            <Text style={styles.caughtEmoji}>🎉</Text>
            <View style={styles.flex}>
              <Text style={[type.title, { color: theme.pastel.mint.fg }]}>All caught up!</Text>
              <Text style={[type.small, { color: theme.textSecondary }]}>
                No vaccines due and no visits in the next two days.
              </Text>
            </View>
          </Card>
        </FadeInView>
      ) : null}

      {/* Quick Actions */}
      <SectionTitle
        title="Quick Actions"
        subtitle="Everything your pet needs, one tap away"
        icon="sparkles-outline"
      />
      <View style={styles.grid}>
        {QUICK_ACTIONS.map((action, i) => (
          <QuickActionTile
            key={action.screen}
            icon={action.icon}
            family={action.family}
            tone={action.tone}
            label={action.label}
            index={i}
            onPress={() => navigation.navigate(action.screen)}
            style={styles.gridItem}
          />
        ))}
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  statsRow: { flexDirection: "row", gap: 10, marginBottom: 4 },
  statSkeleton: { flex: 1, marginVertical: 6 },
  reminderRow: { flexDirection: "row", alignItems: "center", gap: 12 },
  reminderIcon: { width: 46, height: 46, alignItems: "center", justifyContent: "center" },
  reminderIconSm: { width: 32, height: 32, alignItems: "center", justifyContent: "center" },
  vaccHeader: { flexDirection: "row", alignItems: "center", gap: 10, marginBottom: 10 },
  viewAll: {
    flexDirection: "row",
    alignItems: "center",
    gap: 2,
    paddingVertical: 5,
    paddingHorizontal: 10,
    borderRadius: 999,
  },
  vaccRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingVertical: 10,
    paddingHorizontal: 12,
    marginTop: 6,
  },
  more: { marginTop: 8, textAlign: "center" },
  caughtUp: { flexDirection: "row", alignItems: "center", gap: 12 },
  caughtEmoji: { fontSize: 28 },
  grid: {
    flexDirection: "row",
    flexWrap: "wrap",
    marginHorizontal: -5,
  },
  gridItem: { width: "33.333%", padding: 5 },
});
