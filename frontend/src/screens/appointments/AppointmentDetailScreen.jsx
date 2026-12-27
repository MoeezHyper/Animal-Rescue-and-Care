import React, { useCallback, useEffect, useRef, useState } from "react";
import { View, Text, StyleSheet, Alert, KeyboardAvoidingView, InteractionManager } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useFocusEffect } from "@react-navigation/native";
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";
import { useTheme } from "../../context/ThemeContext";
import { useAuth } from "../../context/AuthContext";
import { appointmentApi } from "../../api/index";
import { Screen, ScreenHeader, Card, Button, Input, Badge, Chip, EmptyState, FullScreenLoader, FadeInView, useToast, enter, fadeIn, timingConfig } from "../../ui";
import { formatDate, formatTime, relativeLabel, describeDate, isActive, hasStarted, statusFor, toDateString, isSameLocalDay } from "../../utils/appointmentFormat";
import { refreshAppointmentReminders } from "../../utils/appointmentReminders";
import { isIsoDate } from "../../utils/vaccineFormat";
import { KEYBOARD_BEHAVIOR, errorMessage, useMountedRef, useSingleFlight } from "../../utils/screenHelpers";
import { PAGE_AVOIDS_KEYBOARD } from "../../ui/keyboardScroll";
import { invalidateAppointmentQueries } from "../../utils/queryKeys";
import { possessive } from "../ai/checks";
import { withDr } from "../../utils/vetName";

const addDaysLocal = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return toDateString(d); };
const toForm = (a) => ({
  diagnosis: a?.diagnosis || "",
  prescription: a?.prescription || "",
  notes: a?.notes || "",
  follow_up_date: a?.follow_up_date || "",
});
const sameForm = (a, b) => Object.keys(a).every((k) => (a[k] || "") === (b[k] || ""));
// Same row as before (nothing changed on the server): keep the old object so
// coming back to the screen does not re-render it.
const sameAppt = (a, b) => !!a && !!b && a.id === b.id && a.updated_at === b.updated_at && a.status === b.status;
const FOLLOW_UPS = [{ label: "1 week", days: 7 }, { label: "2 weeks", days: 14 }, { label: "1 month", days: 30 }, { label: "3 months", days: 90 }];

const STEPS = [
  { key: "pending", label: "Requested", icon: "paper-plane" },
  { key: "confirmed", label: "Confirmed", icon: "checkmark" },
  { key: "completed", label: "Completed", icon: "medkit" },
];

// Requested → Confirmed → Completed, with an animated progress line.
function StatusTracker({ status }) {
  const { theme, type } = useTheme();
  const idx = Math.max(0, STEPS.findIndex((s) => s.key === status));
  const [lineW, setLineW] = useState(0);
  const fill = useSharedValue(0);

  useEffect(() => {
    if (lineW > 0) fill.value = withTiming((lineW * idx) / (STEPS.length - 1), timingConfig(400));
  }, [lineW, idx, fill]);

  const fillStyle = useAnimatedStyle(() => ({ width: fill.value }));

  return (
    <View style={styles.tracker} accessibilityLabel={`Status: ${STEPS[idx].label}`}>
      <View style={styles.trackLine} onLayout={(e) => setLineW(e.nativeEvent.layout.width)}>
        <View style={[StyleSheet.absoluteFill, { backgroundColor: theme.surface, borderRadius: 2 }]} />
        <Animated.View style={[styles.trackFill, { backgroundColor: theme.primary }, fillStyle]} />
      </View>
      {STEPS.map((s, i) => {
        const reached = i <= idx;
        return (
          <View key={s.key} style={styles.stepCol}>
            <Animated.View
              entering={fadeIn(80 + i * 60)}
              style={[
                styles.stepDot,
                reached
                  ? { backgroundColor: theme.primary, borderColor: theme.primary }
                  : { backgroundColor: theme.surface, borderColor: theme.border },
              ]}
            >
              <Ionicons name={s.icon} size={15} color={reached ? theme.onPrimary : theme.textMuted} />
            </Animated.View>
            <Text style={[type.caption, { color: reached ? theme.text : theme.textMuted, marginTop: 6 }]}>{s.label}{' '}</Text>
          </View>
        );
      })}
    </View>
  );
}

function InfoRow({ icon, label, value }) {
  const { theme, type, radius } = useTheme();
  if (!value) return null;
  return (
    <View style={styles.infoRow}>
      <View style={[styles.infoIcon, { backgroundColor: theme.primaryLight, borderRadius: radius.sm }]}>
        <Ionicons name={icon} size={16} color={theme.primary} />
      </View>
      <View style={styles.flex}>
        <Text style={[type.caption, { color: theme.textSecondary }]}>{label}</Text>
        <Text style={[type.body, { color: theme.text }]}>{value}</Text>
      </View>
    </View>
  );
}

function CardHeading({ icon, title }) {
  const { theme, type } = useTheme();
  return (
    <View style={styles.heading}>
      <Ionicons name={icon} size={18} color={theme.primary} />
      <Text style={[type.title, styles.flex, { color: theme.text }]}>{title}</Text>
    </View>
  );
}

// Params: { appointmentId, appointment? (for instant render), openConsultation? }
export default function AppointmentDetailScreen({ navigation, route }) {
  const { theme, type, space, radius } = useTheme();
  const toast = useToast();
  const { user, role } = useAuth();
  const { appointmentId, openConsultation } = route.params || {};
  const [appt, setAppt] = useState(route.params?.appointment || null);
  const [loading, setLoading] = useState(!route.params?.appointment);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [showForm, setShowForm] = useState(Boolean(openConsultation));
  const [form, setForm] = useState(() => toForm(route.params?.appointment));
  const [refreshing, setRefreshing] = useState(false);
  const mounted = useMountedRef();
  const guard = useSingleFlight();
  // Reloading on focus must not wipe a consultation the vet is typing.
  const showFormRef = useRef(showForm);
  showFormRef.current = showForm;
  // Typed consultation details that are not saved yet (discard guard below).
  const dirtyRef = useRef(false);
  dirtyRef.current = showForm && !!appt && !sameForm(form, toForm(appt));
  const discardTitle = appt?.status === "completed" ? "Discard your changes?" : "Discard this consultation?";
  const discardTitleRef = useRef(discardTitle);
  discardTitleRef.current = discardTitle;

  // Leaving with unsaved consultation details asks first (Back, swipe, tab).
  useEffect(() => navigation.addListener("beforeRemove", (e) => {
    if (!dirtyRef.current) return;
    e.preventDefault();
    Alert.alert(discardTitleRef.current, undefined, [
      { text: "Keep editing", style: "cancel" },
      { text: "Discard", style: "destructive", onPress: () => navigation.dispatch(e.data.action) },
    ]);
  }), [navigation]);

  const fillForm = (a) => setForm(toForm(a));

  const load = useCallback(async () => {
    setError(null);
    try {
      const res = await appointmentApi.getOne(appointmentId);
      if (!mounted.current) return;
      const next = res.data.appointment;
      setAppt((prev) => (sameAppt(prev, next) ? prev : next));
      if (!showFormRef.current) setForm((prev) => (sameForm(prev, toForm(next)) ? prev : toForm(next)));
    } catch (e) {
      if (mounted.current) setError(errorMessage(e, "Couldn't load this visit."));
    } finally {
      if (mounted.current) setLoading(false);
    }
  }, [appointmentId, mounted]);

  // Reload after the screen transition has finished (no stutter on Back).
  useFocusEffect(useCallback(() => {
    const task = InteractionManager.runAfterInteractions(load);
    return () => task.cancel();
  }, [load]));

  const onRefresh = async () => { setRefreshing(true); await load(); if (mounted.current) setRefreshing(false); };
  const retry = () => { setLoading(true); load(); };

  if (loading && !appt) return <FullScreenLoader message="Fetching the visit…" />;

  if (!appt) {
    return (
      <Screen pattern>
        <ScreenHeader title="Vet visit" compact />
        <EmptyState
          mascot="oops"
          title="Oops! Ruff moment."
          message={error || "This visit is no longer available."}
          action={appointmentId ? { label: "Try again", icon: "refresh", variant: "secondary", onPress: retry } : undefined}
        />
      </Screen>
    );
  }

  const isAssignedVet = appt.vet_id === user?.id;
  const isOwner = appt.owner_id === user?.id && !isAssignedVet;
  const isAdmin = role === "admin";
  const status = statusFor(appt);
  const petName = appt.pets?.name;
  const petVisit = `${possessive(petName)} visit`;
  // A follow-up date that is today or later: the owner can book it right away.
  const followUpDue = appt.status === "completed" && !!appt.follow_up_date && appt.follow_up_date >= toDateString(new Date());
  // Server allows completion from the appointment's (clinic) date onwards.
  const canComplete = isActive(appt) && (hasStarted(appt) || isSameLocalDay(appt.appointment_date));

  const patch = (body, successMsg) => guard(async () => {
    setBusy(true);
    try {
      const res = await appointmentApi.update(appt.id, body);
      invalidateAppointmentQueries();
      if (isOwner) refreshAppointmentReminders(user?.id);
      if (!mounted.current) return true;
      setAppt(res.data.appointment);
      fillForm(res.data.appointment);
      if (successMsg) toast.success(successMsg);
      return true;
    } catch (e) {
      Alert.alert("Couldn't update the visit", errorMessage(e));
      return false;
    } finally {
      if (mounted.current) setBusy(false);
    }
  });

  // Cancel always asks first, then confirms with one toast.
  const askCancel = (message) => {
    if (busy) return;
    Alert.alert(`Cancel ${petVisit}?`, message, [
      { text: "Keep it", style: "cancel" },
      { text: "Cancel visit", style: "destructive", onPress: () => patch({ status: "cancelled" }, "Visit cancelled") },
    ]);
  };
  const closeForm = () => {
    const close = () => { fillForm(appt); setShowForm(false); };
    if (!dirtyRef.current) return close();
    return Alert.alert(discardTitle, undefined, [
      { text: "Keep editing", style: "cancel" },
      { text: "Discard", style: "destructive", onPress: close },
    ]);
  };
  const bookFollowUp = () => navigation.navigate("BookAppointment", {
    vetId: appt.vet_id,
    vetName: appt.vet?.name,
    petId: appt.pet_id,
    petName,
  });

  const saveConsultation = async () => {
    const fu = form.follow_up_date.trim();
    if (fu && !isIsoDate(fu)) return Alert.alert("Check the follow-up date", "That date doesn't look right. Tap a chip like +2 weeks instead.");
    if (appt.status !== "completed" && !form.diagnosis.trim()) return Alert.alert("Add a diagnosis", "Write a short diagnosis to complete the visit.");
    const body = {
      diagnosis: form.diagnosis,
      prescription: form.prescription,
      notes: form.notes,
      follow_up_date: fu || null,
    };
    if (appt.status !== "completed") body.status = "completed";
    const ok = await patch(body, appt.status === "completed" ? "Consultation updated" : `${petVisit} completed`);
    if (ok) setShowForm(false);
    return undefined;
  };

  const openHistory = () => navigation.navigate("ConsultationHistory", { petId: appt.pet_id, petName });
  const openVaccinations = () => navigation.navigate("Vaccination", { petId: appt.pet_id, petName });
  const upcoming = isActive(appt) && !hasStarted(appt);
  const tracked = ["pending", "confirmed", "completed"].includes(status);

  return (
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: theme.background }} behavior={KEYBOARD_BEHAVIOR} enabled={PAGE_AVOIDS_KEYBOARD}>
      <Screen keyboard={false} refreshing={refreshing} onRefresh={onRefresh}>
        <ScreenHeader
          title={petName ? `${possessive(petName)} vet visit` : "Vet visit"}
          tone="sky"
          right={<Badge dot status={status === "missed" ? "closed" : status} label={status === "missed" ? "NOT CLOSED" : status === "pending" ? "REQUESTED" : undefined} />}
        />

        {/* When + status */}
        <FadeInView>
          <Card tint="sky" elevated={false}>
            <View style={styles.whenRow}>
              <View style={styles.flex}>
                <Text style={[type.overline, { color: theme.pastel.sky.fg }]}>{upcoming ? relativeLabel(appt.appointment_date) : "Scheduled for"}</Text>
                <Text style={[type.h2, { color: theme.text, marginTop: 2 }]}>{formatTime(appt.appointment_date)}</Text>
                <Text style={[type.bodyStrong, { color: theme.textSecondary }]}>{formatDate(appt.appointment_date)}</Text>
              </View>
              <View style={[styles.durationPill, { backgroundColor: theme.surface }]}>
                <Ionicons name="hourglass-outline" size={13} color={theme.pastel.sky.fg} />
                <Text style={[type.caption, { color: theme.pastel.sky.fg }]}>{appt.duration_minutes || 30} minutes{' '}</Text>
              </View>
            </View>
            {tracked ? (
              <StatusTracker status={status} />
            ) : (
              <View style={[styles.statusNote, { backgroundColor: status === "cancelled" ? theme.errorSoft : theme.surface, borderRadius: radius.md }]}>
                <Ionicons
                  name={status === "cancelled" ? "close-circle" : "alert-circle-outline"}
                  size={18}
                  color={status === "cancelled" ? theme.error : theme.textSecondary}
                />
                <Text style={[type.small, styles.flex, { color: theme.text }]}>
                  {status === "cancelled" ? "This visit was cancelled." : "This visit is still open."}
                </Text>
              </View>
            )}
          </Card>
        </FadeInView>

        {/* Who / why */}
        <Card index={1}>
          <InfoRow icon="paw" label="Pet" value={`${appt.pets?.name || "-"}${appt.pets?.species ? ` (${appt.pets.species})` : ""}`} />
          <InfoRow icon="medkit-outline" label="Vet" value={appt.vet?.name ? withDr(appt.vet.name) : "Former vet (account removed)"} />
          {!isOwner && (
            <InfoRow
              icon="person-outline"
              label="Owner"
              value={appt.owner ? `${appt.owner.name || "Unknown"}${appt.owner.email ? `\n${appt.owner.email}` : ""}` : "Former user (account removed)"}
            />
          )}
          <InfoRow icon="document-text-outline" label="Reason" value={appt.reason} />
          {appt.status !== "completed" && <InfoRow icon="reader-outline" label="Notes" value={appt.notes} />}
        </Card>

        {appt.status === "completed" && (
          <Card index={2} style={{ borderLeftWidth: 4, borderLeftColor: theme.primary }}>
            <CardHeading icon="clipboard-outline" title="Consultation results" />
            <InfoRow icon="pulse-outline" label="Diagnosis" value={appt.diagnosis || "Not recorded"} />
            <InfoRow icon="medical-outline" label="Prescription" value={appt.prescription} />
            <InfoRow icon="create-outline" label="Vet notes" value={appt.notes} />
            <InfoRow icon="calendar-outline" label="Follow-up" value={appt.follow_up_date ? describeDate(appt.follow_up_date).label : null} />
          </Card>
        )}

        {/* Owner actions */}
        {isOwner && upcoming && (
          <FadeInView index={3} style={styles.actions}>
            <Button title="Reschedule" icon="repeat" variant="secondary" fullWidth
              onPress={() => navigation.navigate("BookAppointment", { vetId: appt.vet_id, vetName: appt.vet?.name, rescheduleId: appt.id, petId: appt.pet_id, petName })} />
            <Button title="Cancel visit" icon="close-circle-outline" variant="danger" fullWidth loading={busy}
              onPress={() => askCancel("The vet will be told that you cancelled.")} />
          </FadeInView>
        )}
        {isOwner && followUpDue && !!appt.vet_id && (
          <FadeInView index={3} style={styles.actions}>
            <Button title="Book follow-up" icon="calendar-outline" fullWidth onPress={bookFollowUp} />
          </FadeInView>
        )}
        {isOwner && (
          <Button title={`${possessive(petName)} vet visits`} icon="library-outline" variant="ghost" fullWidth style={{ marginTop: space.md }} onPress={openHistory} />
        )}

        {/* Vet / admin actions */}
        {/* An admin who booked this visit for their own pet gets the owner actions above. */}
        {(isAssignedVet || (isAdmin && !isOwner)) && isActive(appt) && (
          <FadeInView index={3} style={styles.actions}>
            {appt.status === "pending" && (
              <Button title="Confirm visit" icon="checkmark-circle" fullWidth loading={busy} onPress={() => patch({ status: "confirmed" }, `${petVisit} confirmed`)} />
            )}
            {isAssignedVet && canComplete && !showForm && (
              <Button title="Complete and record consultation" icon="medkit" variant="accent" fullWidth onPress={() => setShowForm(true)} />
            )}
            {isAdmin && !isAssignedVet && canComplete && (
              <Button title="Mark completed" icon="checkmark-done" variant="accent" fullWidth loading={busy} onPress={() => patch({ status: "completed" }, `${petVisit} completed`)} />
            )}
            <Button title="Cancel visit" icon="close-circle-outline" variant="danger" fullWidth disabled={busy}
              onPress={() => askCancel("The owner will see it as cancelled.")} />
            {!canComplete && isAssignedVet && (
              <View style={[styles.hint, { backgroundColor: theme.surfaceAlt, borderRadius: radius.md }]}>
                <Ionicons name="information-circle-outline" size={16} color={theme.textSecondary} />
                <Text style={[type.caption, styles.flex, { color: theme.textSecondary }]}>You can record the consultation on the day of the appointment.</Text>
              </View>
            )}
          </FadeInView>
        )}
        {isAssignedVet && appt.status === "completed" && !showForm && (
          <Button title="Edit consultation" icon="create-outline" variant="secondary" fullWidth style={{ marginTop: space.md }} onPress={() => setShowForm(true)} />
        )}
        {isAssignedVet && (
          <Button title={`${possessive(petName)} vet visits`} icon="library-outline" variant="ghost" fullWidth style={{ marginTop: space.md }} onPress={openHistory} />
        )}
        {/* The server lets the vet see vaccinations only for a visit that wasn't cancelled. */}
        {isAssignedVet && appt.status !== "cancelled" && !!appt.pet_id && (
          <Button title={`${possessive(petName)} vaccinations`} icon="shield-checkmark-outline" variant="ghost" fullWidth style={{ marginTop: space.sm }} onPress={openVaccinations} />
        )}

        {isAssignedVet && showForm && (appt.status === "completed" || canComplete) && (
          <Animated.View entering={enter()}>
            <Card style={{ marginTop: space.md }}>
              <CardHeading icon="medkit-outline" title={appt.status === "completed" ? "Edit consultation" : "Record consultation"} />
              <Input label="Diagnosis *" placeholder="e.g. Otitis externa (left ear)" value={form.diagnosis} onChangeText={(v) => setForm((f) => ({ ...f, diagnosis: v }))} multiline numberOfLines={2} autoCapitalize="sentences" />
              <Input label="Prescription" placeholder="e.g. Ear drops 2x daily for 7 days" value={form.prescription} onChangeText={(v) => setForm((f) => ({ ...f, prescription: v }))} multiline numberOfLines={3} autoCapitalize="sentences" />
              <Input label="Notes" placeholder="Observations, advice for the owner…" value={form.notes} onChangeText={(v) => setForm((f) => ({ ...f, notes: v }))} multiline numberOfLines={3} autoCapitalize="sentences" />
              <Input label="Follow-up date (optional)" placeholder="2026-11-15" hint="Tap a chip or type e.g. 2026-11-15" leftIcon="calendar-outline" value={form.follow_up_date} onChangeText={(v) => setForm((f) => ({ ...f, follow_up_date: v }))} />
              <View style={styles.chips}>
                {FOLLOW_UPS.map((f) => {
                  const date = addDaysLocal(f.days);
                  return (
                    <Chip
                      key={f.label}
                      size="sm"
                      label={`+${f.label}`}
                      selected={form.follow_up_date === date}
                      onPress={() => setForm((s) => ({ ...s, follow_up_date: addDaysLocal(f.days) }))}
                      accessibilityLabel={`Follow-up in ${f.label}`}
                    />
                  );
                })}
                {!!form.follow_up_date && (
                  <Chip size="sm" icon="close" label="Clear" onPress={() => setForm((s) => ({ ...s, follow_up_date: "" }))} accessibilityLabel="Clear follow-up date" />
                )}
              </View>
              <View style={styles.formActions}>
                <Button title={appt.status === "completed" ? "Save changes" : "Complete visit"} icon="checkmark-circle" fullWidth loading={busy} onPress={saveConsultation} />
                <Button title="Close" variant="secondary" fullWidth disabled={busy} onPress={closeForm} />
              </View>
            </Card>
          </Animated.View>
        )}
      </Screen>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  whenRow: { flexDirection: "row", alignItems: "flex-start", gap: 12 },
  durationPill: { flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 10, paddingVertical: 5, borderRadius: 999 },
  tracker: { flexDirection: "row", marginTop: 18 },
  trackLine: { position: "absolute", top: 15, left: "16.66%", right: "16.66%", height: 4, borderRadius: 2, overflow: "hidden" },
  trackFill: { position: "absolute", left: 0, top: 0, bottom: 0, borderRadius: 2 },
  stepCol: { flex: 1, alignItems: "center" },
  stepDot: { width: 34, height: 34, borderRadius: 17, borderWidth: 2, alignItems: "center", justifyContent: "center" },
  statusNote: { flexDirection: "row", alignItems: "center", gap: 10, padding: 12, marginTop: 14 },
  heading: { flexDirection: "row", alignItems: "center", gap: 8, marginBottom: 4 },
  infoRow: { flexDirection: "row", alignItems: "flex-start", gap: 12, paddingVertical: 8 },
  infoIcon: { width: 34, height: 34, alignItems: "center", justifyContent: "center" },
  actions: { gap: 10, marginTop: 12 },
  formActions: { gap: 10, marginTop: 8 },
  hint: { flexDirection: "row", alignItems: "center", gap: 8, padding: 10 },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginBottom: 6 },
});
