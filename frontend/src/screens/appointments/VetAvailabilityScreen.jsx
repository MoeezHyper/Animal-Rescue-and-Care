import React, { useEffect, useState } from "react";
import { View, Text, StyleSheet, ScrollView, TouchableOpacity, ActivityIndicator, Alert, TextInput } from "react-native";
import { useTheme } from "../../context/ThemeContext";
import { vetApi } from "../../api/index";
import { Card } from "../../components/Card";
import { Button } from "../../components/Button";
import { DAY_NAMES } from "../../utils/appointmentFormat";

const SLOT_OPTIONS = [15, 20, 30, 45, 60];
const DISPLAY_ORDER = [1, 2, 3, 4, 5, 6, 0]; // Monday first
let keySeq = 0;
const newKey = () => `r${++keySeq}`;

const toMinutes = (t) => {
  const m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(String(t).trim());
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};
const normalise = (t) => {
  const m = toMinutes(t);
  return m === null ? t : `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
};

/** Returns an error string for a day's ranges, or null. */
const validateDay = (ranges) => {
  const parsed = [];
  for (const r of ranges) {
    const from = toMinutes(r.start_time);
    const to = toMinutes(r.end_time);
    if (from === null || to === null) return "Use 24-hour HH:MM times, e.g. 09:00";
    if (to <= from) return "End time must be after start time";
    if (to - from < r.slot_minutes) return "Range is shorter than one slot";
    parsed.push([from, to]);
  }
  parsed.sort((a, b) => a[0] - b[0]);
  for (let i = 1; i < parsed.length; i += 1) if (parsed[i][0] < parsed[i - 1][1]) return "Time ranges overlap";
  return null;
};

export default function VetAvailabilityScreen({ navigation }) {
  const { theme } = useTheme();
  // { [dow]: [{ key, start_time, end_time, slot_minutes }] }
  const [schedule, setSchedule] = useState({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    vetApi.getMyAvailability()
      .then((res) => {
        const next = {};
        for (const r of res.data.availability || []) {
          (next[r.day_of_week] = next[r.day_of_week] || []).push({
            key: newKey(),
            start_time: String(r.start_time).slice(0, 5),
            end_time: String(r.end_time).slice(0, 5),
            slot_minutes: r.slot_minutes,
          });
        }
        setSchedule(next);
      })
      .catch((e) => Alert.alert("Error", e.message))
      .finally(() => setLoading(false));
  }, []);

  const updateDay = (dow, fn) => setSchedule((s) => ({ ...s, [dow]: fn(s[dow] || []) }));

  const addRange = (dow) => updateDay(dow, (ranges) => {
    const last = ranges[ranges.length - 1];
    if (!last) return [{ key: newKey(), start_time: "09:00", end_time: "13:00", slot_minutes: 30 }];
    // Suggest a range after the last one
    const lastEnd = toMinutes(last.end_time) ?? 13 * 60;
    const start = Math.min(lastEnd + 60, 22 * 60);
    const fmt = (m) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
    return [...ranges, { key: newKey(), start_time: fmt(start), end_time: fmt(Math.min(start + 180, 23 * 60 + 59)), slot_minutes: last.slot_minutes }];
  });

  const removeRange = (dow, key) => updateDay(dow, (ranges) => ranges.filter((r) => r.key !== key));
  const editRange = (dow, key, patch) => updateDay(dow, (ranges) => ranges.map((r) => (r.key === key ? { ...r, ...patch } : r)));

  const copyToWeekdays = (dow) => {
    const src = schedule[dow] || [];
    Alert.alert("Copy hours", `Copy ${DAY_NAMES[dow]}'s hours to Monday–Friday?`, [
      { text: "Cancel", style: "cancel" },
      {
        text: "Copy",
        onPress: () => setSchedule((s) => {
          const next = { ...s };
          [1, 2, 3, 4, 5].forEach((d) => { next[d] = src.map((r) => ({ ...r, key: newKey() })); });
          return next;
        }),
      },
    ]);
  };

  const save = async () => {
    for (const dow of DISPLAY_ORDER) {
      const err = validateDay(schedule[dow] || []);
      if (err) return Alert.alert(`${DAY_NAMES[dow]}`, err);
    }
    const availability = DISPLAY_ORDER.flatMap((dow) => (schedule[dow] || []).map((r) => ({
      day_of_week: dow,
      start_time: normalise(r.start_time),
      end_time: normalise(r.end_time),
      slot_minutes: r.slot_minutes,
    })));
    setSaving(true);
    try {
      await vetApi.updateMyAvailability(availability);
      Alert.alert("✅ Saved", availability.length ? "Your weekly hours are live. Owners can now book these slots." : "All hours cleared — you won't receive new bookings.");
    } catch (e) {
      Alert.alert("Error", e.message);
    } finally {
      setSaving(false);
    }
  };

  if (loading) return <View style={[styles.center, { backgroundColor: theme.background }]}><ActivityIndicator color={theme.primary} /></View>;

  return (
    <ScrollView style={{ flex: 1, backgroundColor: theme.background }} contentContainerStyle={styles.container} keyboardShouldPersistTaps="handled">
      <TouchableOpacity onPress={() => navigation.goBack()}>
        <Text style={[styles.back, { color: theme.primary }]}>← Back</Text>
      </TouchableOpacity>
      <Text style={[styles.title, { color: theme.text }]}>🕒 My Availability</Text>
      <Text style={[styles.subtitle, { color: theme.textSecondary }]}>
        Weekly clinic hours in Pakistan time (24-hour HH:MM). Each range is split into bookable slots. Existing bookings are kept when you change hours.
      </Text>

      {DISPLAY_ORDER.map((dow) => {
        const ranges = schedule[dow] || [];
        const err = ranges.length ? validateDay(ranges) : null;
        return (
          <Card key={dow}>
            <View style={styles.dayHeader}>
              <Text style={[styles.dayName, { color: theme.text }]}>{DAY_NAMES[dow]}</Text>
              <View style={{ flexDirection: "row", gap: 12 }}>
                {ranges.length > 0 && (
                  <TouchableOpacity onPress={() => copyToWeekdays(dow)}>
                    <Text style={[styles.link, { color: theme.accent }]}>Copy to Mon–Fri</Text>
                  </TouchableOpacity>
                )}
                <TouchableOpacity onPress={() => addRange(dow)}>
                  <Text style={[styles.link, { color: theme.primary }]}>+ Add hours</Text>
                </TouchableOpacity>
              </View>
            </View>
            {ranges.length === 0 && <Text style={[styles.closed, { color: theme.textSecondary }]}>Closed</Text>}
            {ranges.map((r) => {
              const from = toMinutes(r.start_time);
              const to = toMinutes(r.end_time);
              const count = from !== null && to !== null && to > from ? Math.floor((to - from) / r.slot_minutes) : 0;
              return (
                <View key={r.key} style={[styles.range, { borderColor: theme.border }]}>
                  <View style={styles.timeRow}>
                    <TextInput
                      value={r.start_time}
                      onChangeText={(v) => editRange(dow, r.key, { start_time: v })}
                      onBlur={() => editRange(dow, r.key, { start_time: normalise(r.start_time) })}
                      placeholder="09:00"
                      placeholderTextColor={theme.textSecondary}
                      maxLength={5}
                      keyboardType="numbers-and-punctuation"
                      style={[styles.timeInput, { color: theme.text, borderColor: theme.border, backgroundColor: theme.surface }]}
                    />
                    <Text style={{ color: theme.textSecondary }}>to</Text>
                    <TextInput
                      value={r.end_time}
                      onChangeText={(v) => editRange(dow, r.key, { end_time: v })}
                      onBlur={() => editRange(dow, r.key, { end_time: normalise(r.end_time) })}
                      placeholder="13:00"
                      placeholderTextColor={theme.textSecondary}
                      maxLength={5}
                      keyboardType="numbers-and-punctuation"
                      style={[styles.timeInput, { color: theme.text, borderColor: theme.border, backgroundColor: theme.surface }]}
                    />
                    <TouchableOpacity onPress={() => removeRange(dow, r.key)} style={styles.remove}>
                      <Text style={{ color: theme.error, fontSize: 18, fontWeight: "700" }}>✕</Text>
                    </TouchableOpacity>
                  </View>
                  <View style={styles.slotRow}>
                    <Text style={[styles.slotLabel, { color: theme.textSecondary }]}>Slot:</Text>
                    {SLOT_OPTIONS.map((m) => {
                      const sel = r.slot_minutes === m;
                      return (
                        <TouchableOpacity key={m} onPress={() => editRange(dow, r.key, { slot_minutes: m })}
                          style={[styles.slotChip, { borderColor: sel ? theme.primary : theme.border, backgroundColor: sel ? theme.primaryLight : "transparent" }]}>
                          <Text style={{ fontSize: 12, fontWeight: "700", color: sel ? theme.primary : theme.textSecondary }}>{m}m</Text>
                        </TouchableOpacity>
                      );
                    })}
                  </View>
                  <Text style={[styles.count, { color: theme.textSecondary }]}>{count} slot{count === 1 ? "" : "s"}</Text>
                </View>
              );
            })}
            {!!err && <Text style={[styles.error, { color: theme.error }]}>⚠️ {err}</Text>}
          </Card>
        );
      })}

      <Button title="Save Weekly Schedule" size="lg" loading={saving} onPress={save} style={{ marginTop: 12 }} />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { padding: 20, paddingTop: 60, paddingBottom: 60 },
  center: { flex: 1, alignItems: "center", justifyContent: "center" },
  back: { fontSize: 15, fontWeight: "600", marginBottom: 12 },
  title: { fontSize: 24, fontWeight: "800" },
  subtitle: { fontSize: 13, marginTop: 4, marginBottom: 12, lineHeight: 18 },
  dayHeader: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  dayName: { fontSize: 15, fontWeight: "700" },
  link: { fontSize: 13, fontWeight: "700" },
  closed: { fontSize: 13, fontStyle: "italic", marginTop: 6 },
  range: { borderWidth: 1, borderRadius: 12, padding: 10, marginTop: 10 },
  timeRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  timeInput: { borderWidth: 1.5, borderRadius: 10, paddingVertical: 8, paddingHorizontal: 10, width: 76, textAlign: "center", fontSize: 15, fontWeight: "600" },
  remove: { marginLeft: "auto", padding: 6 },
  slotRow: { flexDirection: "row", alignItems: "center", gap: 6, marginTop: 8, flexWrap: "wrap" },
  slotLabel: { fontSize: 12, fontWeight: "600" },
  slotChip: { paddingVertical: 4, paddingHorizontal: 8, borderRadius: 8, borderWidth: 1 },
  count: { fontSize: 11, marginTop: 6 },
  error: { fontSize: 12, marginTop: 8, fontWeight: "600" },
});
