import React, { useState, useEffect, useRef } from "react";
import { View, Text, StyleSheet, Pressable, ScrollView } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import Animated from "react-native-reanimated";
import { useTheme } from "../../context/ThemeContext";
import { useAuth } from "../../context/AuthContext";
import { petApi, vaccinationApi, appointmentApi } from "../../api/index";
import { DAY_NAMES, formatDateTime, relativeLabel } from "../../utils/appointmentFormat";
import { syncAppointmentReminders } from "../../utils/appointmentReminders";
import { syncVaccineReminders } from "../../utils/vaccineReminders";
import { formatYmd, dueLabel } from "../../utils/vaccineFormat";
import { getErrorMessage } from "../../api/axiosClient";
import {
  Screen,
  Card,
  Badge,
  Avatar,
  ListRow,
  Divider,
  SectionTitle,
  ErrorState,
  Skeleton,
  PawIcon,
  FadeInView,
  AnimatedPressable,
  usePressScale,
  enteringFor,
  useEntranceAllowed,
} from "../../ui";
import { DashboardHero, VaccineBadge, greetingFor, mascotForSpecies } from "./DashboardKit";
import { NotificationBell } from "../../components/NotificationBell";
import { useCachedQuery } from "../../hooks/useCachedQuery";
import { qk, TTL } from "../../utils/queryKeys";
import { CHECK_ORDER, CHECKS, isAiPet, openChooser, openScan } from "../ai/checks";
import { CheckIcon } from "../ai/aiUi";
import { needsAttention, petVaccineStatus } from "../../utils/petStatus";
import { withDr } from "../../utils/vetName";
const EMPTY_LIST = [];

const MONTH_NAMES = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];
// "Sunday, 13 December" for the hero.
const todayLabel = (d = new Date()) => `${DAY_NAMES[d.getDay()]}, ${d.getDate()} ${MONTH_NAMES[d.getMonth()]}`;

// The three AI checks in the featured card: Mood, Eye and Breed check.
const AI_CHECKS = CHECK_ORDER.map((k) => CHECKS[k]);

const PET_CARD_WIDTH = 132;

// One pet in the horizontal "Your pets" strip.
function PetCard({ pet, health, index, onPress }) {
  const { theme, type } = useTheme();
  return (
    <Card
      index={index}
      padding={12}
      onPress={onPress}
      accessibilityLabel={`Open ${pet.name}${health ? `, ${health.label}` : ""}`}
      style={styles.petCard}
    >
      <Avatar uri={pet.avatar_url} name={pet.name} species={pet.species} size={48} />
      <Text style={[type.title, styles.petName, { color: theme.text }]} numberOfLines={1}>
        {pet.name}
      </Text>
      <Text style={[type.small, { color: theme.textSecondary }]} numberOfLines={1}>
        {pet.breed || pet.species || "Pet"}
      </Text>
      {health ? (
        <Badge label={health.short || health.label} tone={health.tone} icon={health.icon} size="sm" style={styles.petBadge} />
      ) : null}
    </Card>
  );
}

// Dashed "Add pet" card at the end of the strip.
function AddPetCard({ index, onPress }) {
  const { theme, type, radius } = useTheme();
  const { animatedStyle, handlers } = usePressScale(0.97);
  // Same once-per-screen entrance as the pet cards next to it.
  const preset = enteringFor(index);
  const allowed = useEntranceAllowed(!!preset);
  return (
    <Animated.View entering={allowed ? preset : undefined} style={styles.addWrap}>
      <AnimatedPressable
        onPress={onPress}
        {...handlers}
        accessibilityRole="button"
        accessibilityLabel="Add pet"
        style={[
          styles.addCard,
          { borderColor: theme.primarySoft, backgroundColor: theme.primaryLight, borderRadius: radius.lg },
          animatedStyle,
        ]}
      >
        <View style={[styles.addIcon, { backgroundColor: theme.surface }]}>
          <Ionicons name="add" size={24} color={theme.primary} />
        </View>
        <Text style={[type.smallStrong, { color: theme.primary }]}>Add pet{' '}</Text>
      </AnimatedPressable>
    </Animated.View>
  );
}

// One of the three equal options inside the featured AI card.
function CheckOption({ check, petName, onPress }) {
  const { theme, type, radius } = useTheme();
  const { animatedStyle, handlers } = usePressScale(0.96);
  const fg = theme.pastel.lavender.fg;
  return (
    <AnimatedPressable
      onPress={onPress}
      {...handlers}
      accessibilityRole="button"
      accessibilityLabel={petName ? `${check.name} for ${petName}` : `${check.name}, pick who it's for`}
      style={[styles.checkOption, { backgroundColor: theme.surface, borderRadius: radius.md }, animatedStyle]}
    >
      <CheckIcon check={check.key} size={24} color={fg} />
      <Text style={[type.smallStrong, { color: theme.text }]} numberOfLines={1}>
        {check.name}{' '}
      </Text>
    </AnimatedPressable>
  );
}

export default function UserDashboardScreen({ navigation }) {
  const { theme, type, radius, space } = useTheme();
  const { user } = useAuth();
  const userId = user?.id;
  const [refreshing, setRefreshing] = useState(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Home is visited constantly: all three sections come from the shared
  // cache (same entries as Pet Health, Vaccinations and Appointments) and
  // are refetched only when stale or after a change, not on every focus.
  const petsQ = useCachedQuery(
    qk.pets(),
    () => petApi.getAll().then((res) => res?.data?.pets || []),
    { ttl: TTL.pets },
  );
  // Overdue + due within 30 days + core vaccines never started, all pets.
  const vaccQ = useCachedQuery(
    qk.vaccinationsUpcoming(),
    async () => {
      const res = await vaccinationApi.getUpcoming();
      const due = res?.data?.vaccinations || [];
      syncVaccineReminders(due, userId);
      return due;
    },
    { ttl: TTL.vaccinations },
  );
  // Upcoming vet appointments (+ resync local reminders)
  const apptQ = useCachedQuery(
    qk.appointments("upcoming"),
    async () => {
      const res = await appointmentApi.getAll({ scope: "upcoming" });
      const list = res?.data?.appointments || [];
      syncAppointmentReminders(list, userId);
      return list;
    },
    { ttl: TTL.appointments },
  );

  const pets = petsQ.data || EMPTY_LIST;
  const upcoming = vaccQ.data || EMPTY_LIST;
  // Recomputed each render, so a past visit is never shown as upcoming.
  const now = Date.now();
  const futureAppts = (apptQ.data || EMPTY_LIST)
    .filter((a) => new Date(a.appointment_date).getTime() > now)
    .sort((a, b) => new Date(a.appointment_date).getTime() - new Date(b.appointment_date).getTime());
  // Reminders: next 48 h only.
  const soonAppts = futureAppts.filter((a) => new Date(a.appointment_date).getTime() - now <= 48 * 3600 * 1000);
  const nextAppt = futureAppts[0] || null;
  // Only the pets request decides the error banner (the others are optional).
  const loadError = petsQ.error ? getErrorMessage(petsQ.error, "Couldn't load your dashboard.") : null;
  const settled = (q) => q.hasData || !!q.error;
  const petsSettled = settled(petsQ);
  const loaded = petsSettled && settled(vaccQ) && settled(apptQ);

  const onRefresh = async () => {
    if (refreshing) return;
    setRefreshing(true);
    try {
      await Promise.all([petsQ.refetch(), vaccQ.refetch(), apptQ.refetch()]);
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
  // "Due" counts only what needs doing now (overdue, due soon, not started);
  // vaccines dated later in the month are "coming up" (same split as Vaccinations).
  const overdueCount = upcoming.filter((v) => v.status === "overdue").length;
  const dueCount = upcoming.filter(needsAttention).length;
  const comingCount = upcoming.length - dueCount;
  const hasOverdue = overdueCount > 0;
  const vaccTone = hasOverdue ? "rose" : dueCount > 0 ? "butter" : "mint";
  const vp = theme.pastel[vaccTone];
  const sky = theme.pastel.sky;
  const lavender = theme.pastel.lavender;
  const comingText = `${comingCount} coming up`;
  let vaccCardTitle = comingText;
  if (dueCount > 0) {
    vaccCardTitle = dueCount === 1 ? "1 vaccine due" : `${dueCount} vaccines due`;
    if (comingCount > 0) vaccCardTitle += ` · ${comingText}`;
  }

  // Vaccine badge per pet (only once the vaccines list has loaded).
  const healthFor = (pet) => petVaccineStatus(vaccQ.hasData ? upcoming : null, pet.id);

  const openPet = (pet) =>
    navigation.navigate("PetDetail", {
      petId: pet.id,
      petName: pet.name,
      petSpecies: pet.species,
      petBreed: pet.breed,
      petAvatar: pet.avatar_url || null,
    });
  const openPets = () => navigation.navigate("PetHealth");
  const addPet = () => navigation.navigate("AddPet");

  const firstPet = pets[0];
  // The AI card only talks about cats and dogs (the checks support no other
  // species), so a rabbit added last never becomes "Check on Hopper".
  const aiPets = pets.filter(isAiPet);
  const aiPet = aiPets[0] || null;
  const runCheck = (k) => (aiPet ? openScan(navigation, { check: k, pet: aiPet }) : openChooser(navigation, { check: k }));

  // Hero bubble: the owner's own pet instead of a stock cartoon. The first pet
  // in the list (the API returns the most recently added first) - photo if it has one, otherwise the
  // mascot for its species; no pets → the brand paw. Empty while the pets
  // request is still loading, so the bubble never flips dog → photo.
  const heroPet = petsSettled ? firstPet || null : null;
  const heroPetPhoto = heroPet && heroPet.avatar_url ? heroPet.avatar_url : null;

  // Live subtitles for the Care rows.
  const vetSubtitle = nextAppt ? `Next: ${formatDateTime(nextAppt.appointment_date)}` : "Book a check-up";
  let vaccSubtitle = "Shots and boosters";
  if (vaccQ.hasData && pets.length > 0) {
    const parts = [];
    if (overdueCount > 0) parts.push(`${overdueCount} overdue`);
    if (dueCount - overdueCount > 0) parts.push(`${dueCount - overdueCount} due`);
    if (comingCount > 0) parts.push(comingText);
    vaccSubtitle = parts.length ? parts.join(" · ") : "All up to date";
  }

  const showPetsSection = !loadError || pets.length > 0;

  return (
    <Screen refreshing={refreshing} onRefresh={onRefresh} pattern>
      <DashboardHero
        celebrate="home"
        kicker={`${greeting.text} ${greeting.emoji}`}
        title={displayName}
        subtitle={todayLabel()}
        mascot={heroPet ? mascotForSpecies(heroPet.species) : "paw"}
        avatar={heroPetPhoto ? { uri: heroPetPhoto, name: heroPet.name, species: heroPet.species } : undefined}
        bubblePending={!petsSettled}
        onBubblePress={heroPet ? () => openPet(heroPet) : undefined}
        bubbleAccessibilityLabel={heroPet ? `Open ${heroPet.name || "your pet"}'s profile` : undefined}
        action={<NotificationBell />}
      />

      {loadError ? (
        <ErrorState compact message={loadError} onRetry={onRefresh} retrying={refreshing} />
      ) : null}

      {/* Your pets: horizontal strip + Add pet */}
      {showPetsSection ? (
        <>
          <SectionTitle
            title="Your pets"
            actionLabel={pets.length > 0 ? "Manage" : undefined}
            onAction={openPets}
            style={styles.firstSection}
          />
          {!petsSettled ? (
            <View
              style={styles.petSkeletonRow}
              accessibilityRole="progressbar"
              accessibilityLabel="Loading your pets"
            >
              {[0, 1, 2].map((i) => (
                <Skeleton key={i} width={PET_CARD_WIDTH} height={148} radius={radius.lg} />
              ))}
            </View>
          ) : pets.length === 0 ? (
            <Card index={0} onPress={addPet} accessibilityLabel="Add your first pet">
              <View style={styles.row}>
                <View style={[styles.iconBubble, { backgroundColor: theme.primaryLight, borderRadius: radius.md }]}>
                  <PawIcon size={22} color={theme.primary} />
                </View>
                <View style={styles.flex}>
                  <Text style={[type.title, { color: theme.text }]}>Add your first pet</Text>
                  <Text style={[type.small, { color: theme.textSecondary }]}>
                    Their vaccines, vet visits and health checks will show up here.
                  </Text>
                </View>
                <Ionicons name="add-circle" size={26} color={theme.primary} />
              </View>
            </Card>
          ) : (
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              style={{ marginHorizontal: -space.screen }}
              contentContainerStyle={[styles.petStrip, { paddingHorizontal: space.screen }]}
            >
              {pets.map((pet, i) => (
                <PetCard key={pet.id} pet={pet} health={healthFor(pet)} index={i} onPress={() => openPet(pet)} />
              ))}
              <AddPetCard index={pets.length} onPress={addPet} />
            </ScrollView>
          )}
        </>
      ) : null}

      {/* Featured: AI health check */}
      <Card tint="lavender" index={1} style={styles.featured} padding={18}>
        {/* Kicker + link on their own line so the headline gets the full width on small phones. */}
        <View style={styles.featuredTop}>
          <Text style={[type.overline, styles.flex, { color: lavender.fg }]} numberOfLines={1}>
            AI health check
          </Text>
          <Pressable
            onPress={openPets}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel="Open Pet health"
            style={({ pressed }) => [
              styles.pill,
              { backgroundColor: theme.surface, opacity: pressed ? 0.7 : 1 },
            ]}
          >
            <Text style={[type.caption, { color: lavender.fg }]}>Pet health{' '}</Text>
            <Ionicons name="chevron-forward" size={13} color={lavender.fg} />
          </Pressable>
        </View>
        <View style={styles.row}>
          {aiPet ? (
            <Avatar uri={aiPet.avatar_url} name={aiPet.name} species={aiPet.species} size={44} />
          ) : (
            <View style={[styles.iconBubble, { backgroundColor: theme.surface, borderRadius: radius.md }]}>
              <Ionicons name="pulse" size={22} color={lavender.fg} />
            </View>
          )}
          <Text style={[type.h2, styles.flex, { color: theme.text }]} numberOfLines={2} accessibilityRole="header">
            {aiPet ? `Check on ${aiPet.name}` : "Run a health check"}
          </Text>
          {aiPets.length > 1 ? (
            <Pressable
              onPress={() => openChooser(navigation)}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel="Check a different pet"
              style={({ pressed }) => [
                styles.pill,
                { backgroundColor: theme.surface, opacity: pressed ? 0.7 : 1 },
              ]}
            >
              <Text style={[type.caption, { color: lavender.fg }]}>Change{' '}</Text>
            </Pressable>
          ) : null}
        </View>
        <Text style={[type.small, styles.featuredCopy, { color: theme.textSecondary }]}>
          Mood check uses a short sound. Eye and Breed checks use a photo.
        </Text>
        <View style={styles.checkRow}>
          {AI_CHECKS.map((check) => (
            <CheckOption key={check.key} check={check} petName={aiPet?.name} onPress={() => runCheck(check.key)} />
          ))}
        </View>
      </Card>

      {/* Reminders: appointments in the next 48h + vaccines due */}
      {(soonAppts.length > 0 || upcoming.length > 0) && <SectionTitle title="Reminders" />}

      {soonAppts.map((a, i) => (
        <Card
          key={a.id}
          tint="sky"
          index={i}
          onPress={() => navigation.navigate("AppointmentDetail", { appointmentId: a.id, appointment: a })}
          accessibilityLabel={`Upcoming appointment for ${a.pets?.name || "your pet"}, ${relativeLabel(a.appointment_date)}`}
        >
          <View style={styles.row}>
            <View style={[styles.iconBubble, { backgroundColor: theme.surface, borderRadius: radius.md }]}>
              <Ionicons name="calendar" size={22} color={sky.fg} />
            </View>
            <View style={styles.flex}>
              <Text style={[type.caption, { color: sky.fg }]} numberOfLines={1}>
                Vet visit · {relativeLabel(a.appointment_date)}
              </Text>
              <Text style={[type.title, { color: theme.text }]} numberOfLines={2}>
                {a.pets?.name || "Your pet"} with {withDr(a.vet?.name || "-")}
              </Text>
              <Text style={[type.small, { color: theme.textSecondary }]}>
                {formatDateTime(a.appointment_date)}
              </Text>
            </View>
            <Badge inRow status={a.status} size="sm" />
          </View>
        </Card>
      ))}

      {/* Vaccines (Module 10): due now (overdue, due soon, not started) and coming up this month */}
      {upcoming.length > 0 && (
        <FadeInView index={soonAppts.length}>
          <Card tint={vaccTone}>
            <View style={styles.vaccHeader}>
              <View style={[styles.iconBubbleSm, { backgroundColor: theme.surface, borderRadius: radius.sm }]}>
                <Ionicons
                  name={hasOverdue ? "alert-circle" : dueCount > 0 ? "medkit" : "calendar-outline"}
                  size={18}
                  color={vp.fg}
                />
              </View>
              <Text style={[type.title, styles.flex, { color: theme.text }]} numberOfLines={2}>
                {vaccCardTitle}
              </Text>
              <Pressable
                onPress={() => navigation.navigate("Vaccination")}
                hitSlop={8}
                accessibilityRole="button"
                accessibilityLabel="View all vaccines"
                style={({ pressed }) => [
                  styles.pill,
                  { backgroundColor: theme.surface, opacity: pressed ? 0.7 : 1 },
                ]}
              >
                <Text style={[type.caption, { color: vp.fg }]}>View all{' '}</Text>
                <Ionicons name="chevron-forward" size={13} color={vp.fg} />
              </Pressable>
            </View>
            {upcoming.slice(0, 3).map((v) => (
              <Pressable
                key={v.id}
                onPress={() =>
                  navigation.navigate("Vaccination", {
                    petId: v.pet_id,
                    petName: v.pet_name || v.pets?.name,
                    vaccineKey: v.vaccine_key,
                  })
                }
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
                      : "Not started"}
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
        <FadeInView index={2}>
          <Card tint="mint" elevated={false} padding={14} style={styles.caughtUp}>
            <Text style={styles.caughtEmoji}>🎉</Text>
            <View style={styles.flex}>
              <Text style={[type.title, { color: theme.pastel.mint.fg }]}>All caught up</Text>
              <Text style={[type.small, { color: theme.textSecondary }]}>
                No vaccines due and no vet visits in the next two days.
              </Text>
            </View>
          </Card>
        </FadeInView>
      ) : null}

      {/* Care: one grouped card of rows */}
      <SectionTitle title="Care" />
      <Card padding={4} index={3}>
        <ListRow
          icon="medkit-outline"
          tone="sky"
          title="Vet visits"
          subtitle={vetSubtitle}
          onPress={() => navigation.navigate("Appointments")}
          accessibilityLabel={`Vet visits, ${vetSubtitle}`}
        />
        <Divider inset />
        <ListRow
          icon={hasOverdue ? "alert-circle-outline" : "shield-checkmark-outline"}
          tone={hasOverdue ? "rose" : "butter"}
          title="Vaccinations"
          subtitle={vaccSubtitle}
          onPress={() => navigation.navigate("Vaccination")}
          accessibilityLabel={`Vaccinations, ${vaccSubtitle}`}
        />
        <Divider inset />
        <ListRow
          icon="nutrition-outline"
          tone="peach"
          title="Nutrition"
          subtitle="Meals and daily goal"
          onPress={() => navigation.navigate("Nutrition")}
          accessibilityLabel="Nutrition, meals and daily goal"
        />
        <Divider inset />
        <ListRow
          icon="document-text-outline"
          tone="sky"
          title="Medical records"
          subtitle="Vet reports, read and saved"
          onPress={() => navigation.navigate("MedicalRecords")}
          accessibilityLabel="Medical records, vet reports read and saved"
        />
      </Card>
    </Screen>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  row: { flexDirection: "row", alignItems: "center", gap: 12 },
  firstSection: { marginTop: 2 },
  petSkeletonRow: { flexDirection: "row", gap: 10, marginVertical: 6, overflow: "hidden" },
  petStrip: { gap: 10 },
  petCard: { width: PET_CARD_WIDTH },
  petName: { marginTop: 10 },
  petBadge: { marginTop: 8 },
  addWrap: { width: 104, marginVertical: 6 },
  addCard: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    borderWidth: 1.5,
    borderStyle: "dashed",
    padding: 12,
  },
  addIcon: { width: 44, height: 44, borderRadius: 22, alignItems: "center", justifyContent: "center" },
  featured: { marginTop: 16 },
  featuredTop: { flexDirection: "row", alignItems: "center", gap: 12, marginBottom: 10 },
  featuredCopy: { marginTop: 10 },
  checkRow: { flexDirection: "row", gap: 8, marginTop: 14 },
  checkOption: { flex: 1, alignItems: "center", gap: 6, paddingVertical: 14, paddingHorizontal: 6 },
  iconBubble: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  iconBubbleSm: { width: 32, height: 32, alignItems: "center", justifyContent: "center" },
  vaccHeader: { flexDirection: "row", alignItems: "center", gap: 10, marginBottom: 10 },
  pill: {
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
  caughtEmoji: { fontSize: 26 },
});
