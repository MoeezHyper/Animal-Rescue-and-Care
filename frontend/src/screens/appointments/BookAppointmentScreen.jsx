import React, { useCallback, useEffect, useRef, useState } from "react";
import { View, Text, StyleSheet, ScrollView, Alert, KeyboardAvoidingView } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import Animated, {
  FadeIn, FadeInDown, ZoomIn, interpolateColor, useAnimatedStyle, useSharedValue, withSequence, withSpring, withTiming,
} from "react-native-reanimated";
import { useTheme } from "../../context/ThemeContext";
import { useAuth } from "../../context/AuthContext";
import { appointmentApi, vetApi } from "../../api/index";
import {
  Screen, ScreenHeader, Card, Button, Input, Chip, Avatar, ErrorState, Skeleton, PawLoader, Mascot, SuccessBurst,
  FadeInView, AnimatedPressable,
} from "../../ui";
import { PetPicker } from "../../components/PetPicker";
import { DAY_SHORT, describeDate, formatTime, formatDateTime, formatFee, deviceDiffersFromClinic } from "../../utils/appointmentFormat";
import { refreshAppointmentReminders } from "../../utils/appointmentReminders";
import { KEYBOARD_BEHAVIOR, errorMessage, useMountedRef } from "../../utils/screenHelpers";
import { invalidateAppointmentQueries } from "../../utils/queryKeys";

const DAYS_AHEAD = 14;

const SLOT_GROUPS = [
  { key: "morning", label: "Morning", icon: "sunny-outline", test: (h) => h < 12 },
  { key: "afternoon", label: "Afternoon", icon: "partly-sunny-outline", test: (h) => h >= 12 && h < 17 },
  { key: "evening", label: "Evening", icon: "moon-outline", test: (h) => h >= 17 },
];

// Numbered step title; the number turns into a check once the step is done.
function StepHeader({ n, title, done, right }) {
  const { theme, type } = useTheme();
  return (
    <View style={styles.stepHeader}>
      <View style={[styles.stepCircle, { backgroundColor: done ? theme.primary : theme.primaryLight }]}>
        {done ? (
          <Animated.View key="done" entering={ZoomIn.springify().damping(12)}>
            <Ionicons name="checkmark" size={15} color={theme.onPrimary} />
          </Animated.View>
        ) : (
          <Text style={[type.caption, { color: theme.primary }]}>{n}</Text>
        )}
      </View>
      <Text style={[type.title, styles.flex, { color: theme.text }]}>{title}</Text>
      {right}
    </View>
  );
}

// Calendar day in the horizontal strip: colour fill animates in and the chip
// gives a small "pop" when it becomes selected.
function DateChip({ day, selected, onPress }) {
  const { theme, type, radius, motion } = useTheme();
  const info = describeDate(day.date);
  const none = day.slots.length === 0;
  const on = useSharedValue(selected ? 1 : 0);
  const scale = useSharedValue(1);
  const firstRun = useRef(true);

  useEffect(() => {
    on.value = withTiming(selected ? 1 : 0, { duration: motion.duration.base });
    if (firstRun.current) {
      firstRun.current = false;
      return;
    }
    if (selected) scale.value = withSequence(withTiming(1.08, { duration: 110 }), withSpring(1, motion.springBouncy));
  }, [selected, on, scale, motion.duration.base, motion.springBouncy]);

  const offBg = theme.surface;
  const onBg = theme.primary;
  const offBorder = theme.border;
  const fgOff = theme.text;
  const subOff = theme.textSecondary;
  const countOff = none ? theme.textMuted : theme.primary;
  const fgOn = theme.onPrimary;

  const boxStyle = useAnimatedStyle(() => ({
    backgroundColor: interpolateColor(on.value, [0, 1], [offBg, onBg]),
    borderColor: interpolateColor(on.value, [0, 1], [offBorder, onBg]),
    transform: [{ scale: scale.value }],
  }));
  const mainStyle = useAnimatedStyle(() => ({ color: interpolateColor(on.value, [0, 1], [fgOff, fgOn]) }));
  const subStyle = useAnimatedStyle(() => ({ color: interpolateColor(on.value, [0, 1], [subOff, fgOn]) }));
  const countStyle = useAnimatedStyle(() => ({ color: interpolateColor(on.value, [0, 1], [countOff, fgOn]) }));

  return (
    <AnimatedPressable
      onPress={onPress}
      onPressIn={() => { scale.value = withSpring(0.93, motion.spring); }}
      onPressOut={() => { scale.value = withSpring(1, motion.springBouncy); }}
      accessibilityRole="button"
      accessibilityLabel={`${info.label}, ${none ? "no free slots" : `${day.slots.length} free slots`}`}
      accessibilityState={{ selected }}
      style={[styles.dateChip, { borderRadius: radius.md, opacity: none && !selected ? 0.55 : 1 }, boxStyle]}
    >
      <Animated.Text style={[type.caption, subStyle]}>{DAY_SHORT[info.dow]}</Animated.Text>
      <Animated.Text style={[type.h2, mainStyle]}>{info.day}</Animated.Text>
      <Animated.Text style={[type.caption, subStyle, { fontSize: 11 }]}>{info.month}</Animated.Text>
      <Animated.Text style={[type.caption, countStyle, styles.dateCount]}>
        {none ? "—" : `${day.slots.length} free`}
      </Animated.Text>
    </AnimatedPressable>
  );
}

// Params: { vetId, vetName, fee }  — or for rescheduling: { vetId, vetName, rescheduleId, petName }
export default function BookAppointmentScreen({ navigation, route }) {
  const { theme, type, space, radius } = useTheme();
  const { user } = useAuth();
  const { vetId, vetName, fee, rescheduleId, petName } = route.params || {};
  const [days, setDays] = useState([]);
  const [selectedDate, setSelectedDate] = useState(null);
  const [selectedSlot, setSelectedSlot] = useState(null);
  const [petId, setPetId] = useState("");
  const [reason, setReason] = useState("");
  const [loadingSlots, setLoadingSlots] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState(null);
  // Set after a successful booking: shows the confirmation screen.
  const [done, setDone] = useState(null);
  const mounted = useMountedRef();
  const inFlight = useRef(false);
  const slotsReq = useRef(0);

  const loadSlots = useCallback(async (keepDate) => {
    const id = ++slotsReq.current;
    setLoadingSlots(true);
    setError(null);
    try {
      if (!vetId) throw new Error("No vet selected. Go back and choose a vet.");
      const res = await vetApi.getSlots(vetId, { days: DAYS_AHEAD });
      if (!mounted.current || id !== slotsReq.current) return;
      const list = (res.data.days || []).map((d) => ({ ...d, slots: Array.isArray(d.slots) ? d.slots : [] }));
      setDays(list);
      setSelectedDate((prev) => {
        const wanted = keepDate || prev;
        if (wanted && list.some((d) => d.date === wanted)) return wanted;
        return (list.find((d) => d.slots.length) || list[0])?.date || null;
      });
    } catch (e) {
      if (mounted.current && id === slotsReq.current) setError(errorMessage(e, "Could not load free slots."));
    } finally {
      if (mounted.current && id === slotsReq.current) setLoadingSlots(false);
    }
  }, [vetId, mounted]);

  useEffect(() => { loadSlots(); }, [loadSlots]);

  const day = days.find((d) => d.date === selectedDate);

  const submit = async () => {
    if (inFlight.current) return undefined; // double-tap guard
    if (!rescheduleId && !petId) return Alert.alert("Missing info", "Please choose which pet the appointment is for.");
    if (!selectedSlot) return Alert.alert("Missing info", "Please pick a time slot.");
    if (!rescheduleId && !reason.trim()) return Alert.alert("Missing info", "Please describe the reason for the visit.");
    inFlight.current = true;
    setSubmitting(true);
    try {
      const res = rescheduleId
        ? await appointmentApi.reschedule(rescheduleId, selectedSlot.start)
        : await appointmentApi.create({ pet_id: petId, vet_id: vetId, appointment_date: selectedSlot.start, reason: reason.trim() });
      const appt = res.data.appointment || { appointment_date: selectedSlot.start };
      invalidateAppointmentQueries();
      refreshAppointmentReminders(user?.id);
      if (!mounted.current) return undefined;
      setDone({
        when: appt.appointment_date,
        vet: vetName || appt.vet?.name ? `Dr. ${vetName || appt.vet.name}` : "the vet",
        minutes: selectedSlot.slot_minutes,
      });
    } catch (e) {
      if (e.status === 409) {
        Alert.alert("Slot unavailable", e.message || "That slot was just booked. Please pick another time.");
        if (mounted.current) {
          setSelectedSlot(null);
          loadSlots(selectedDate);
        }
      } else {
        Alert.alert(rescheduleId ? "Could not reschedule" : "Could not book", errorMessage(e));
      }
    } finally {
      inFlight.current = false;
      if (mounted.current) setSubmitting(false);
    }
    return undefined;
  };

  // ── Confirmation ────────────────────────────────────────────────────────
  if (done) {
    return (
      <Screen pattern>
        <View style={styles.successWrap}>
          <View style={styles.successArt}>
            <Animated.View entering={ZoomIn.springify().damping(14)} style={[styles.successBlob, { backgroundColor: theme.pastel.sky.bg }]}>
              <Mascot name="dog" size={120} />
            </Animated.View>
            <Animated.View
              entering={ZoomIn.delay(220).springify().damping(10)}
              style={[styles.successCheck, { backgroundColor: theme.primary, borderColor: theme.background }]}
            >
              <Ionicons name="checkmark" size={26} color={theme.onPrimary} />
            </Animated.View>
            <SuccessBurst play={1} size={240} />
          </View>

          <FadeInView delay={180} style={styles.successTexts}>
            <Text style={[type.h2, styles.centerText, { color: theme.text }]}>
              {rescheduleId ? "Rescheduled" : "Appointment requested"}
            </Text>
            <Text style={[type.body, styles.centerText, { color: theme.textSecondary, marginTop: 6 }]}>
              The vet will confirm it shortly. We'll remind you before the visit.
            </Text>
          </FadeInView>

          <FadeInView delay={260} style={styles.fullWidth}>
            <Card tint="sky" elevated={false} style={{ marginTop: space.xl }}>
              <View style={styles.summaryLine}>
                <Ionicons name="calendar" size={18} color={theme.pastel.sky.fg} />
                <Text style={[type.bodyStrong, styles.flex, { color: theme.text }]}>{formatDateTime(done.when)}</Text>
              </View>
              <View style={[styles.summaryLine, { marginTop: space.sm }]}>
                <Ionicons name="medkit" size={18} color={theme.pastel.sky.fg} />
                <Text style={[type.body, styles.flex, { color: theme.text }]}>with {done.vet}</Text>
              </View>
              {!!done.minutes && (
                <View style={[styles.summaryLine, { marginTop: space.sm }]}>
                  <Ionicons name="hourglass-outline" size={18} color={theme.pastel.sky.fg} />
                  <Text style={[type.body, styles.flex, { color: theme.text }]}>{done.minutes} minutes</Text>
                </View>
              )}
            </Card>
            <Button
              title="View my appointments"
              icon="calendar-outline"
              size="lg"
              fullWidth
              onPress={() => navigation.navigate("Appointments")}
              style={{ marginTop: space.lg }}
            />
            <Button
              title="Back to vet"
              variant="ghost"
              fullWidth
              onPress={() => navigation.goBack()}
              style={{ marginTop: space.sm }}
            />
          </FadeInView>
        </View>
      </Screen>
    );
  }

  // ── Booking form ────────────────────────────────────────────────────────
  const step = (n) => (rescheduleId ? n - 1 : n);
  const groups = day
    ? SLOT_GROUPS.map((g) => ({ ...g, slots: day.slots.filter((s) => g.test(new Date(s.start).getHours())) })).filter((g) => g.slots.length)
    : [];
  const feeText = formatFee(fee);

  const footer = (
    <View>
      {selectedSlot && (
        <Animated.View
          key={selectedSlot.start}
          entering={FadeInDown.springify().damping(18)}
          style={[styles.summary, { backgroundColor: theme.primaryLight, borderRadius: radius.md }]}
        >
          <Ionicons name="calendar" size={16} color={theme.primary} />
          <Text style={[type.smallStrong, styles.flex, { color: theme.text }]} numberOfLines={2}>
            {formatDateTime(selectedSlot.start)} ({selectedSlot.slot_minutes} min)
          </Text>
        </Animated.View>
      )}
      <Button
        title={rescheduleId ? "Confirm New Time" : "Confirm Booking"}
        icon="checkmark-circle"
        onPress={submit}
        loading={submitting}
        size="lg"
        fullWidth
        disabled={!selectedSlot}
      />
    </View>
  );

  return (
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: theme.background }} behavior={KEYBOARD_BEHAVIOR}>
      <Screen keyboard={false} footer={footer}>
        <ScreenHeader
          title={rescheduleId ? "Reschedule" : "Book Appointment"}
          emoji={rescheduleId ? "🔁" : "📅"}
          tone="sky"
          subtitle={rescheduleId ? "Pick a new time that works for you" : "A few taps and you're all set"}
        />

        <FadeInView index={0}>
          <Card tint="sky" elevated={false} padding={14}>
            <View style={styles.vetRow}>
              <Avatar name={`Dr. ${vetName || ""}`} size={46} tone="sky" />
              <View style={styles.flex}>
                <Text style={[type.caption, { color: theme.pastel.sky.fg }]}>with</Text>
                <Text style={[type.title, { color: theme.text }]} numberOfLines={1}>Dr. {vetName || "—"}</Text>
              </View>
              {!!feeText && (
                <View style={[styles.feePill, { backgroundColor: theme.surface }]}>
                  <Text style={[type.smallStrong, { color: theme.pastel.sky.fg }]}>{feeText}{' '}</Text>
                </View>
              )}
            </View>
            {!!rescheduleId && (
              <View style={[styles.petLine, { borderTopColor: theme.pastel.sky.border }]}>
                <Text style={[type.small, { color: theme.textSecondary }]}>Pet:{' '}</Text>
                <Text style={[type.smallStrong, styles.flex, { color: theme.text }]}>🐾 {petName || "—"}</Text>
              </View>
            )}
          </Card>
        </FadeInView>

        {!rescheduleId && (
          <Card index={1}>
            <StepHeader n={1} title="Choose your pet" done={!!petId} />
            <PetPicker value={petId} onChange={setPetId} label="Who's visiting the vet?" />
          </Card>
        )}

        <Card index={2}>
          <StepHeader n={step(2)} title={rescheduleId ? "Choose a new date" : "Choose a date"} done={!!selectedDate && !!day?.slots.length} />
          {loadingSlots && !days.length ? (
            <View style={styles.skeletonStrip}>
              {[0, 1, 2, 3, 4].map((i) => <Skeleton key={i} width={64} height={96} radius={radius.md} />)}
            </View>
          ) : error ? (
            <ErrorState compact message={error} onRetry={() => loadSlots()} />
          ) : (
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.dateStrip}
              style={styles.dateScroller}
            >
              {days.map((d) => (
                <DateChip
                  key={d.date}
                  day={d}
                  selected={d.date === selectedDate}
                  onPress={() => { setSelectedDate(d.date); setSelectedSlot(null); }}
                />
              ))}
            </ScrollView>
          )}
        </Card>

        <Card index={3}>
          <StepHeader
            n={step(3)}
            title={rescheduleId ? "Choose a new time" : "Choose a time"}
            done={!!selectedSlot}
            right={day ? <Text style={[type.caption, { color: theme.textMuted }]}>{describeDate(day.date).label}{' '}</Text> : null}
          />
          {loadingSlots && days.length > 0 ? (
            <PawLoader size="sm" label="Checking the vet's diary…" />
          ) : loadingSlots ? (
            <View style={styles.slotWrap}>
              {[0, 1, 2, 3, 4, 5].map((i) => <Skeleton key={i} width={92} height={38} radius={999} />)}
            </View>
          ) : day && day.slots.length ? (
            <Animated.View key={day.date} entering={FadeIn.duration(260)}>
              {groups.map((g) => (
                <View key={g.key} style={styles.group}>
                  <View style={styles.groupHead}>
                    <Ionicons name={g.icon} size={14} color={theme.textSecondary} />
                    <Text style={[type.caption, { color: theme.textSecondary }]}>{g.label}{' '}</Text>
                  </View>
                  <View style={styles.slotWrap}>
                    {g.slots.map((s) => (
                      <Chip
                        key={s.start}
                        label={formatTime(s.start)}
                        selected={selectedSlot?.start === s.start}
                        onPress={() => setSelectedSlot(s)}
                        accessibilityLabel={`${formatTime(s.start)}${selectedSlot?.start === s.start ? ", selected" : ""}`}
                      />
                    ))}
                  </View>
                </View>
              ))}
            </Animated.View>
          ) : (
            !error && (
              <View style={[styles.noSlots, { backgroundColor: theme.surfaceAlt, borderRadius: radius.md }]}>
                <Ionicons name="calendar-clear-outline" size={18} color={theme.textMuted} />
                <Text style={[type.small, styles.flex, { color: theme.textSecondary }]}>No free slots on this day — try another date.</Text>
              </View>
            )
          )}
          {deviceDiffersFromClinic() && (
            <View style={styles.tzNote}>
              <Ionicons name="globe-outline" size={13} color={theme.textMuted} />
              <Text style={[type.caption, styles.flex, { color: theme.textMuted }]}>Times are shown in your device's time zone.</Text>
            </View>
          )}
        </Card>

        {!rescheduleId && (
          <Card index={4}>
            <StepHeader n={4} title="Reason for visit" done={!!reason.trim()} />
            <Input
              placeholder="e.g. Vaccination, skin rash, annual check-up"
              value={reason}
              onChangeText={setReason}
              multiline
              numberOfLines={3}
              autoCapitalize="sentences"
              hint="A short note helps the vet prepare."
              accessibilityLabel="Reason for visit"
            />
          </Card>
        )}
      </Screen>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  fullWidth: { alignSelf: "stretch" },
  centerText: { textAlign: "center" },
  stepHeader: { flexDirection: "row", alignItems: "center", gap: 10, marginBottom: 12 },
  stepCircle: { width: 26, height: 26, borderRadius: 13, alignItems: "center", justifyContent: "center" },
  vetRow: { flexDirection: "row", alignItems: "center", gap: 12 },
  feePill: { paddingHorizontal: 10, paddingVertical: 5, borderRadius: 999 },
  petLine: { flexDirection: "row", alignItems: "center", gap: 6, marginTop: 12, paddingTop: 10, borderTopWidth: StyleSheet.hairlineWidth },
  dateScroller: { flexGrow: 0, marginHorizontal: -16 },
  dateStrip: { gap: 8, paddingVertical: 4, paddingHorizontal: 16 },
  skeletonStrip: { flexDirection: "row", gap: 8, overflow: "hidden" },
  dateChip: { width: 64, paddingVertical: 10, borderWidth: 1.5, alignItems: "center" },
  dateCount: { fontSize: 10, marginTop: 4 },
  group: { marginBottom: 10 },
  groupHead: { flexDirection: "row", alignItems: "center", gap: 6, marginBottom: 8 },
  slotWrap: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  noSlots: { flexDirection: "row", alignItems: "center", gap: 10, padding: 12 },
  tzNote: { flexDirection: "row", alignItems: "center", gap: 6, marginTop: 6 },
  summary: { flexDirection: "row", alignItems: "center", gap: 8, padding: 10, marginBottom: 10 },
  successWrap: { flex: 1, alignItems: "center", justifyContent: "center", paddingVertical: 24 },
  successArt: { width: 180, height: 180, alignItems: "center", justifyContent: "center" },
  successBlob: { width: 160, height: 160, borderRadius: 80, alignItems: "center", justifyContent: "center" },
  successCheck: {
    position: "absolute", right: 14, bottom: 14, width: 48, height: 48, borderRadius: 24,
    alignItems: "center", justifyContent: "center", borderWidth: 4,
  },
  successTexts: { alignItems: "center", marginTop: 16, paddingHorizontal: 12 },
});
