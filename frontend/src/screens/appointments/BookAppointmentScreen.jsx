import React, { useCallback, useEffect, useState } from "react";
import { View, Text, StyleSheet, ScrollView, TouchableOpacity, ActivityIndicator, Alert } from "react-native";
import { useTheme } from "../../context/ThemeContext";
import { useAuth } from "../../context/AuthContext";
import { appointmentApi, vetApi } from "../../api/index";
import { Card } from "../../components/Card";
import { Button } from "../../components/Button";
import { Input } from "../../components/Input";
import { PetPicker } from "../../components/PetPicker";
import { describeDate, formatTime, formatDateTime, formatFee, deviceDiffersFromClinic } from "../../utils/appointmentFormat";
import { refreshAppointmentReminders } from "../../utils/appointmentReminders";

const DAYS_AHEAD = 14;

// Params: { vetId, vetName, fee }  — or for rescheduling: { vetId, vetName, rescheduleId, petName }
export default function BookAppointmentScreen({ navigation, route }) {
  const { theme } = useTheme();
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

  const loadSlots = useCallback(async (keepDate) => {
    setLoadingSlots(true);
    setError(null);
    try {
      const res = await vetApi.getSlots(vetId, { days: DAYS_AHEAD });
      const list = res.data.days || [];
      setDays(list);
      setSelectedDate((prev) => {
        const wanted = keepDate || prev;
        if (wanted && list.some((d) => d.date === wanted)) return wanted;
        return (list.find((d) => d.slots.length) || list[0])?.date || null;
      });
    } catch (e) {
      setError(e.message);
    } finally {
      setLoadingSlots(false);
    }
  }, [vetId]);

  useEffect(() => { loadSlots(); }, [loadSlots]);

  const day = days.find((d) => d.date === selectedDate);

  const submit = async () => {
    if (!rescheduleId && !petId) return Alert.alert("Missing info", "Please choose which pet the appointment is for.");
    if (!selectedSlot) return Alert.alert("Missing info", "Please pick a time slot.");
    if (!rescheduleId && !reason.trim()) return Alert.alert("Missing info", "Please describe the reason for the visit.");
    setSubmitting(true);
    try {
      const res = rescheduleId
        ? await appointmentApi.reschedule(rescheduleId, selectedSlot.start)
        : await appointmentApi.create({ pet_id: petId, vet_id: vetId, appointment_date: selectedSlot.start, reason: reason.trim() });
      const appt = res.data.appointment;
      refreshAppointmentReminders(user?.id);
      Alert.alert(
        rescheduleId ? "✅ Rescheduled" : "✅ Appointment requested",
        `${formatDateTime(appt.appointment_date)} with Dr. ${vetName || appt.vet?.name || ""}.\nThe vet will confirm it shortly. We'll remind you before the visit.`,
        [{ text: "View my appointments", onPress: () => navigation.navigate("Appointments") }]
      );
    } catch (e) {
      if (e.status === 409) {
        Alert.alert("Slot unavailable", e.message || "That slot was just booked. Please pick another time.");
        setSelectedSlot(null);
        loadSlots(selectedDate);
      } else {
        Alert.alert("Error", e.message);
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <ScrollView style={{ flex: 1, backgroundColor: theme.background }} contentContainerStyle={styles.container} keyboardShouldPersistTaps="handled">
      <TouchableOpacity onPress={() => navigation.goBack()}>
        <Text style={[styles.back, { color: theme.primary }]}>← Back</Text>
      </TouchableOpacity>
      <Text style={[styles.title, { color: theme.text }]}>{rescheduleId ? "🔁 Reschedule" : "📅 Book Appointment"}</Text>
      <Text style={[styles.subtitle, { color: theme.textSecondary }]}>
        with Dr. {vetName}{formatFee(fee) ? ` · ${formatFee(fee)}` : ""}
      </Text>

      <Card>
        {rescheduleId ? (
          <Text style={[styles.label, { color: theme.textSecondary }]}>Pet: <Text style={{ color: theme.text }}>🐾 {petName || "—"}</Text></Text>
        ) : (
          <PetPicker value={petId} onChange={setPetId} label="1. Choose your pet" />
        )}

        <Text style={[styles.label, { color: theme.textSecondary }]}>{rescheduleId ? "Choose a new date" : "2. Choose a date"}</Text>
        {loadingSlots && !days.length ? (
          <ActivityIndicator color={theme.primary} style={{ marginVertical: 12 }} />
        ) : error ? (
          <View>
            <Text style={[styles.empty, { color: theme.error }]}>{error}</Text>
            <Button title="Retry" variant="secondary" size="sm" onPress={() => loadSlots()} />
          </View>
        ) : (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.dateStrip}>
            {days.map((d) => {
              const info = describeDate(d.date);
              const selected = d.date === selectedDate;
              const none = d.slots.length === 0;
              return (
                <TouchableOpacity
                  key={d.date}
                  onPress={() => { setSelectedDate(d.date); setSelectedSlot(null); }}
                  style={[styles.dateChip, {
                    borderColor: selected ? theme.primary : theme.border,
                    backgroundColor: selected ? theme.primary : theme.surface,
                    opacity: none && !selected ? 0.5 : 1,
                  }]}
                >
                  <Text style={[styles.dateDow, { color: selected ? "#fff" : theme.textSecondary }]}>{["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][info.dow]}</Text>
                  <Text style={[styles.dateDay, { color: selected ? "#fff" : theme.text }]}>{info.day}</Text>
                  <Text style={[styles.dateMonth, { color: selected ? "#fff" : theme.textSecondary }]}>{info.month}</Text>
                  <Text style={[styles.dateCount, { color: selected ? "#fff" : none ? theme.textSecondary : theme.primary }]}>
                    {none ? "—" : `${d.slots.length} free`}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </ScrollView>
        )}

        <Text style={[styles.label, { color: theme.textSecondary, marginTop: 14 }]}>
          {rescheduleId ? "Choose a new time" : "3. Choose a time"}{day ? ` · ${describeDate(day.date).label}` : ""}
        </Text>
        {loadingSlots && days.length > 0 ? (
          <ActivityIndicator color={theme.primary} />
        ) : day && day.slots.length ? (
          <View style={styles.slotWrap}>
            {day.slots.map((s) => {
              const selected = selectedSlot?.start === s.start;
              return (
                <TouchableOpacity
                  key={s.start}
                  onPress={() => setSelectedSlot(s)}
                  style={[styles.slot, { borderColor: selected ? theme.primary : theme.border, backgroundColor: selected ? theme.primaryLight : theme.surface }]}
                >
                  <Text style={[styles.slotText, { color: selected ? theme.primary : theme.text }]}>{formatTime(s.start)}</Text>
                </TouchableOpacity>
              );
            })}
          </View>
        ) : (
          !error && <Text style={[styles.empty, { color: theme.textSecondary }]}>No free slots on this day — try another date.</Text>
        )}
        {deviceDiffersFromClinic() && (
          <Text style={[styles.note, { color: theme.textSecondary }]}>Times are shown in your device's time zone.</Text>
        )}

        {!rescheduleId && (
          <Input
            label="4. Reason for visit"
            placeholder="e.g. Vaccination, skin rash, annual check-up"
            value={reason}
            onChangeText={setReason}
            multiline
            numberOfLines={3}
            autoCapitalize="sentences"
            style={{ marginTop: 14 }}
          />
        )}

        {selectedSlot && (
          <View style={[styles.summary, { backgroundColor: theme.primaryLight }]}>
            <Text style={[styles.summaryText, { color: theme.text }]}>🗓️ {formatDateTime(selectedSlot.start)} ({selectedSlot.slot_minutes} min)</Text>
          </View>
        )}

        <Button title={rescheduleId ? "Confirm New Time" : "Confirm Booking"} onPress={submit} loading={submitting} size="lg" disabled={!selectedSlot} style={{ marginTop: 8 }} />
      </Card>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { padding: 20, paddingTop: 60, paddingBottom: 40 },
  back: { fontSize: 15, fontWeight: "600", marginBottom: 12 },
  title: { fontSize: 24, fontWeight: "800" },
  subtitle: { fontSize: 14, marginTop: 4, marginBottom: 14 },
  label: { fontSize: 13, fontWeight: "600", marginBottom: 8 },
  dateStrip: { gap: 8, paddingVertical: 2 },
  dateChip: { width: 64, paddingVertical: 10, borderRadius: 14, borderWidth: 1.5, alignItems: "center" },
  dateDow: { fontSize: 11, fontWeight: "700" },
  dateDay: { fontSize: 20, fontWeight: "800", marginVertical: 2 },
  dateMonth: { fontSize: 11 },
  dateCount: { fontSize: 10, fontWeight: "700", marginTop: 4 },
  slotWrap: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  slot: { paddingVertical: 10, paddingHorizontal: 14, borderRadius: 12, borderWidth: 1.5, minWidth: 92, alignItems: "center" },
  slotText: { fontSize: 14, fontWeight: "700" },
  empty: { fontSize: 13, fontStyle: "italic", marginVertical: 8 },
  note: { fontSize: 12, fontStyle: "italic", marginTop: 8 },
  summary: { borderRadius: 12, padding: 12, marginBottom: 8 },
  summaryText: { fontSize: 14, fontWeight: "600" },
});
