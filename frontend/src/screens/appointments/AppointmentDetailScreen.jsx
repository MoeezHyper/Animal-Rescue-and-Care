import React, { useCallback, useState } from "react";
import { View, Text, StyleSheet, ScrollView, TouchableOpacity, ActivityIndicator, Alert, RefreshControl } from "react-native";
import { useFocusEffect } from "@react-navigation/native";
import { useTheme } from "../../context/ThemeContext";
import { useAuth } from "../../context/AuthContext";
import { appointmentApi } from "../../api/index";
import { Card } from "../../components/Card";
import { Button } from "../../components/Button";
import { Input } from "../../components/Input";
import { Badge } from "../../components/Badge";
import { formatDateTime, formatDate, isActive, hasStarted, statusFor, toDateString, isSameLocalDay } from "../../utils/appointmentFormat";
import { refreshAppointmentReminders } from "../../utils/appointmentReminders";

const addDaysLocal = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return toDateString(d); };
const FOLLOW_UPS = [{ label: "1 week", days: 7 }, { label: "2 weeks", days: 14 }, { label: "1 month", days: 30 }, { label: "3 months", days: 90 }];

// Params: { appointmentId, appointment? (for instant render), openConsultation? }
export default function AppointmentDetailScreen({ navigation, route }) {
  const { theme } = useTheme();
  const { user, role } = useAuth();
  const { appointmentId, openConsultation } = route.params || {};
  const [appt, setAppt] = useState(route.params?.appointment || null);
  const [loading, setLoading] = useState(!route.params?.appointment);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [showForm, setShowForm] = useState(Boolean(openConsultation));
  const [form, setForm] = useState({ diagnosis: "", prescription: "", notes: "", follow_up_date: "" });

  const fillForm = (a) => setForm({
    diagnosis: a.diagnosis || "",
    prescription: a.prescription || "",
    notes: a.notes || "",
    follow_up_date: a.follow_up_date || "",
  });

  const load = useCallback(async () => {
    setError(null);
    try {
      const res = await appointmentApi.getOne(appointmentId);
      setAppt(res.data.appointment);
      fillForm(res.data.appointment);
    } catch (e) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  }, [appointmentId]);

  useFocusEffect(useCallback(() => { load(); }, [load]));

  if (loading && !appt) {
    return <View style={[styles.center, { backgroundColor: theme.background }]}><ActivityIndicator color={theme.primary} /></View>;
  }

  const isAssignedVet = appt && appt.vet_id === user?.id;
  const isOwner = appt && appt.owner_id === user?.id && !isAssignedVet;
  const isAdmin = role === "admin";
  const status = appt ? statusFor(appt) : null;
  // Server allows completion from the appointment's (clinic) date onwards.
  const canComplete = appt && isActive(appt) && (hasStarted(appt) || isSameLocalDay(appt.appointment_date));

  const patch = async (body, successMsg) => {
    setBusy(true);
    try {
      const res = await appointmentApi.update(appt.id, body);
      setAppt(res.data.appointment);
      fillForm(res.data.appointment);
      if (isOwner) refreshAppointmentReminders(user?.id);
      if (successMsg) Alert.alert("✅ Saved", successMsg);
      return true;
    } catch (e) {
      Alert.alert("Error", e.message);
      return false;
    } finally {
      setBusy(false);
    }
  };

  const confirmAction = (title, message, onYes, destructive) =>
    Alert.alert(title, message, [{ text: "No", style: "cancel" }, { text: "Yes", style: destructive ? "destructive" : "default", onPress: onYes }]);

  const saveConsultation = async () => {
    const fu = form.follow_up_date.trim();
    if (fu && !/^\d{4}-\d{2}-\d{2}$/.test(fu)) return Alert.alert("Invalid date", "Follow-up date must be YYYY-MM-DD.");
    if (appt.status !== "completed" && !form.diagnosis.trim()) return Alert.alert("Missing info", "Please enter a diagnosis.");
    const body = {
      diagnosis: form.diagnosis,
      prescription: form.prescription,
      notes: form.notes,
      follow_up_date: fu || null,
    };
    if (appt.status !== "completed") body.status = "completed";
    const ok = await patch(body, appt.status === "completed" ? "Consultation updated." : "Appointment completed and consultation recorded.");
    if (ok) setShowForm(false);
  };

  const Row = ({ icon, label, value }) => (value ? (
    <View style={styles.infoRow}>
      <Text style={[styles.infoLabel, { color: theme.textSecondary }]}>{icon} {label}</Text>
      <Text style={[styles.infoValue, { color: theme.text }]}>{value}</Text>
    </View>
  ) : null);

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: theme.background }}
      contentContainerStyle={styles.container}
      keyboardShouldPersistTaps="handled"
      refreshControl={<RefreshControl refreshing={false} onRefresh={load} tintColor={theme.primary} />}
    >
      <TouchableOpacity onPress={() => navigation.goBack()}>
        <Text style={[styles.back, { color: theme.primary }]}>← Back</Text>
      </TouchableOpacity>

      {!appt ? (
        <Text style={[styles.empty, { color: theme.error }]}>{error || "Appointment not found"}</Text>
      ) : (
        <>
          <View style={styles.headerRow}>
            <Text style={[styles.title, { color: theme.text }]}>🩺 Appointment</Text>
            <Badge status={status} label={status === "missed" ? "NOT ATTENDED" : undefined} />
          </View>

          <Card>
            <Text style={[styles.when, { color: theme.accent }]}>{formatDateTime(appt.appointment_date)}</Text>
            <Text style={[styles.duration, { color: theme.textSecondary }]}>{appt.duration_minutes || 30} minutes</Text>
            <Row icon="🐾" label="Pet" value={`${appt.pets?.name || "—"}${appt.pets?.species ? ` (${appt.pets.species})` : ""}`} />
            <Row icon="🩺" label="Vet" value={appt.vet?.name ? `Dr. ${appt.vet.name}` : null} />
            {!isOwner && <Row icon="👤" label="Owner" value={appt.owner ? `${appt.owner.name}${appt.owner.email ? `\n${appt.owner.email}` : ""}` : null} />}
            <Row icon="📝" label="Reason" value={appt.reason} />
            {appt.status !== "completed" && <Row icon="🗒️" label="Notes" value={appt.notes} />}
          </Card>

          {appt.status === "completed" && (
            <Card style={{ borderLeftWidth: 4, borderLeftColor: theme.primary }}>
              <Text style={[styles.section, { color: theme.text }]}>📋 Consultation Results</Text>
              <Row icon="🩻" label="Diagnosis" value={appt.diagnosis || "Not recorded"} />
              <Row icon="💊" label="Prescription" value={appt.prescription} />
              <Row icon="🗒️" label="Vet notes" value={appt.notes} />
              <Row icon="📅" label="Follow-up" value={appt.follow_up_date ? formatDate(`${appt.follow_up_date}T12:00:00`) : null} />
            </Card>
          )}

          {/* Owner actions */}
          {isOwner && isActive(appt) && !hasStarted(appt) && (
            <View style={styles.actions}>
              <Button title="🔁 Reschedule" variant="secondary" onPress={() => navigation.navigate("BookAppointment", { vetId: appt.vet_id, vetName: appt.vet?.name, rescheduleId: appt.id, petName: appt.pets?.name })} />
              <Button title="Cancel Appointment" variant="danger" loading={busy}
                onPress={() => confirmAction("Cancel appointment?", "The vet will be notified that you cancelled.", () => patch({ status: "cancelled" }), true)} />
            </View>
          )}
          {isOwner && (
            <Button title="📚 Consultation history" variant="ghost" style={{ marginTop: 10 }}
              onPress={() => navigation.navigate("ConsultationHistory", { petId: appt.pet_id, petName: appt.pets?.name })} />
          )}

          {/* Vet / admin actions */}
          {(isAssignedVet || isAdmin) && isActive(appt) && (
            <View style={styles.actions}>
              {appt.status === "pending" && (
                <Button title="✓ Confirm Appointment" loading={busy} onPress={() => patch({ status: "confirmed" })} />
              )}
              {isAssignedVet && canComplete && !showForm && (
                <Button title="🩺 Complete & Record Consultation" variant="accent" onPress={() => setShowForm(true)} />
              )}
              {isAdmin && !isAssignedVet && canComplete && (
                <Button title="Mark Completed" variant="accent" loading={busy} onPress={() => patch({ status: "completed" })} />
              )}
              <Button title="Cancel Appointment" variant="danger" disabled={busy}
                onPress={() => confirmAction("Cancel appointment?", "The owner will see it as cancelled.", () => patch({ status: "cancelled" }), true)} />
              {!canComplete && isAssignedVet && (
                <Text style={[styles.hint, { color: theme.textSecondary }]}>You can record the consultation on the day of the appointment.</Text>
              )}
            </View>
          )}
          {isAssignedVet && appt.status === "completed" && !showForm && (
            <Button title="✏️ Edit Consultation" variant="secondary" style={{ marginTop: 12 }} onPress={() => setShowForm(true)} />
          )}
          {isAssignedVet && (
            <Button title="📚 Pet's consultation history" variant="ghost" style={{ marginTop: 10 }}
              onPress={() => navigation.navigate("ConsultationHistory", { petId: appt.pet_id, petName: appt.pets?.name })} />
          )}

          {isAssignedVet && showForm && (appt.status === "completed" || canComplete) && (
            <Card style={{ marginTop: 12 }}>
              <Text style={[styles.section, { color: theme.text }]}>🩺 Record Consultation</Text>
              <Input label="Diagnosis *" placeholder="e.g. Otitis externa (left ear)" value={form.diagnosis} onChangeText={(v) => setForm((f) => ({ ...f, diagnosis: v }))} multiline numberOfLines={2} autoCapitalize="sentences" />
              <Input label="Prescription" placeholder="e.g. Ear drops 2x daily for 7 days" value={form.prescription} onChangeText={(v) => setForm((f) => ({ ...f, prescription: v }))} multiline numberOfLines={3} autoCapitalize="sentences" />
              <Input label="Notes" placeholder="Observations, advice for the owner…" value={form.notes} onChangeText={(v) => setForm((f) => ({ ...f, notes: v }))} multiline numberOfLines={3} autoCapitalize="sentences" />
              <Input label="Follow-up date (YYYY-MM-DD, optional)" placeholder="2026-11-15" value={form.follow_up_date} onChangeText={(v) => setForm((f) => ({ ...f, follow_up_date: v }))} />
              <View style={styles.chips}>
                {FOLLOW_UPS.map((f) => (
                  <TouchableOpacity key={f.label} onPress={() => setForm((s) => ({ ...s, follow_up_date: addDaysLocal(f.days) }))}
                    style={[styles.chip, { borderColor: theme.border, backgroundColor: theme.surface }]}>
                    <Text style={[styles.chipText, { color: theme.text }]}>+{f.label}</Text>
                  </TouchableOpacity>
                ))}
                {!!form.follow_up_date && (
                  <TouchableOpacity onPress={() => setForm((s) => ({ ...s, follow_up_date: "" }))} style={[styles.chip, { borderColor: theme.border }]}>
                    <Text style={[styles.chipText, { color: theme.error }]}>Clear</Text>
                  </TouchableOpacity>
                )}
              </View>
              <View style={styles.actions}>
                <Button title={appt.status === "completed" ? "Save Changes" : "Complete Appointment"} loading={busy} onPress={saveConsultation} />
                <Button title="Close" variant="secondary" onPress={() => { fillForm(appt); setShowForm(false); }} />
              </View>
            </Card>
          )}
        </>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { padding: 20, paddingTop: 60, paddingBottom: 60 },
  center: { flex: 1, alignItems: "center", justifyContent: "center" },
  back: { fontSize: 15, fontWeight: "600", marginBottom: 12 },
  headerRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginBottom: 8 },
  title: { fontSize: 24, fontWeight: "800" },
  when: { fontSize: 17, fontWeight: "800" },
  duration: { fontSize: 12, marginBottom: 8 },
  section: { fontSize: 15, fontWeight: "700", marginBottom: 8 },
  infoRow: { marginTop: 8 },
  infoLabel: { fontSize: 12, fontWeight: "600" },
  infoValue: { fontSize: 14, marginTop: 2, lineHeight: 20 },
  actions: { gap: 10, marginTop: 12 },
  hint: { fontSize: 12, fontStyle: "italic", textAlign: "center" },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginBottom: 6 },
  chip: { paddingVertical: 6, paddingHorizontal: 10, borderRadius: 10, borderWidth: 1 },
  chipText: { fontSize: 12, fontWeight: "600" },
  empty: { textAlign: "center", fontSize: 14, marginTop: 20 },
});
