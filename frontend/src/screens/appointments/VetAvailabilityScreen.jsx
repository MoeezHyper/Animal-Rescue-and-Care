import React, { useCallback, useEffect, useRef, useState } from "react";
import { View, Text, StyleSheet, Alert, TextInput, KeyboardAvoidingView } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import Animated from "react-native-reanimated";
import { useTheme } from "../../context/ThemeContext";
import { vetApi } from "../../api/index";
import { Screen, ScreenHeader, Card, Button, Badge, Chip, IconButton, EmptyState, FullScreenLoader, FadeInView, PawIcon, useToast, enter, exitFade } from "../../ui";
import { DAY_NAMES } from "../../utils/appointmentFormat";
import { KEYBOARD_BEHAVIOR, errorMessage, useMountedRef } from "../../utils/screenHelpers";
import { invalidateVetQueries } from "../../utils/queryKeys";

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
const slotCount = (r) => {
  const from = toMinutes(r.start_time);
  const to = toMinutes(r.end_time);
  return from !== null && to !== null && to > from ? Math.floor((to - from) / r.slot_minutes) : 0;
};

// One string for the whole week, to tell whether anything changed since the last load or save.
const snapshot = (schedule) => DISPLAY_ORDER
  .map((dow) => (schedule[dow] || []).map((r) => `${normalise(r.start_time)}-${normalise(r.end_time)}-${r.slot_minutes}`).join(","))
  .join("|");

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

// HH:MM field (raw TextInput is not covered by the global font patch).
function TimeField({ value, onChangeText, onBlur, placeholder, label }) {
  const { theme, font, radius } = useTheme();
  const [focused, setFocused] = useState(false);
  return (
    <TextInput
      value={value}
      onChangeText={onChangeText}
      onFocus={() => setFocused(true)}
      onBlur={() => { setFocused(false); onBlur(); }}
      placeholder={placeholder}
      placeholderTextColor={theme.textMuted}
      maxLength={5}
      keyboardType="numbers-and-punctuation"
      accessibilityLabel={label}
      style={[
        styles.timeInput,
        font.semibold ? { fontFamily: font.semibold } : { fontWeight: "600" },
        {
          color: theme.text,
          borderColor: focused ? theme.primary : theme.border,
          backgroundColor: theme.surface,
          borderRadius: radius.sm,
        },
      ]}
    />
  );
}

export default function VetAvailabilityScreen({ navigation }) {
  const { theme, type, space, radius } = useTheme();
  const toast = useToast();
  // { [dow]: [{ key, start_time, end_time, slot_minutes }] }
  const [schedule, setSchedule] = useState({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  // Saving replaces the whole week, so never offer "Save" over a schedule that failed to load.
  const [loadError, setLoadError] = useState(null);
  const mounted = useMountedRef();
  const inFlight = useRef(false);
  // The week as last loaded or saved; anything else is unsaved work.
  const savedRef = useRef(null);
  const dirtyRef = useRef(false);
  dirtyRef.current = !loading && !loadError && savedRef.current !== null && snapshot(schedule) !== savedRef.current;

  // Leaving with unsaved hours asks first (Back, swipe, tab).
  useEffect(() => navigation.addListener("beforeRemove", (e) => {
    if (!dirtyRef.current) return;
    e.preventDefault();
    Alert.alert("Discard your changes?", undefined, [
      { text: "Keep editing", style: "cancel" },
      { text: "Discard", style: "destructive", onPress: () => navigation.dispatch(e.data.action) },
    ]);
  }), [navigation]);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await vetApi.getMyAvailability();
      const next = {};
      for (const r of res.data.availability || []) {
        (next[r.day_of_week] = next[r.day_of_week] || []).push({
          key: newKey(),
          start_time: String(r.start_time).slice(0, 5),
          end_time: String(r.end_time).slice(0, 5),
          slot_minutes: r.slot_minutes,
        });
      }
      if (mounted.current) {
        savedRef.current = snapshot(next);
        setSchedule(next);
      }
    } catch (e) {
      if (mounted.current) setLoadError(errorMessage(e, "Could not load your hours."));
    } finally {
      if (mounted.current) setLoading(false);
    }
  }, [mounted]);

  useEffect(() => { load(); }, [load]);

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
  // Normalise from the latest state (not the render-time closure) when a field loses focus.
  const normaliseField = (dow, key, field) =>
    updateDay(dow, (ranges) => ranges.map((r) => (r.key === key ? { ...r, [field]: normalise(r[field]) } : r)));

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
    if (inFlight.current || loadError) return undefined;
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
    const saved = snapshot(schedule);
    const doSave = async () => {
      inFlight.current = true;
      setSaving(true);
      try {
        await vetApi.updateMyAvailability(availability);
        invalidateVetQueries();
        savedRef.current = saved;
        toast.success(availability.length ? "Hours saved. Owners can book these slots now." : "All hours cleared. You won't get new bookings.");
      } catch (e) {
        Alert.alert("Couldn't save your hours", errorMessage(e));
      } finally {
        inFlight.current = false;
        if (mounted.current) setSaving(false);
      }
    };
    if (!availability.length) {
      return Alert.alert("Clear all hours?", "Owners won't be able to book new appointments with you until you add hours again.", [
        { text: "Cancel", style: "cancel" },
        { text: "Clear hours", style: "destructive", onPress: doSave },
      ]);
    }
    return doSave();
  };

  if (loading) return <FullScreenLoader message="Opening your weekly diary…" />;

  if (loadError) {
    return (
      <Screen pattern>
        <ScreenHeader title="My hours" compact />
        <EmptyState
          mascot="oops"
          title="Oops! Ruff moment."
          message={loadError}
          action={{ label: "Try again", icon: "refresh", onPress: load }}
        />
        <Button title="Back" icon="arrow-back" variant="secondary" onPress={() => navigation.goBack()} style={styles.selfCenter} />
      </Screen>
    );
  }

  const openDays = DISPLAY_ORDER.filter((dow) => (schedule[dow] || []).length > 0);
  const weeklySlots = DISPLAY_ORDER.reduce((sum, dow) => sum + (schedule[dow] || []).reduce((s, r) => s + slotCount(r), 0), 0);

  const footer = (
    <Button title="Save hours" icon="checkmark-circle" size="lg" fullWidth loading={saving} onPress={save} />
  );

  return (
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: theme.background }} behavior={KEYBOARD_BEHAVIOR}>
      <Screen keyboard={false} footer={footer}>
        <ScreenHeader title="My hours" tone="sky" subtitle="Set the weekly hours owners can book" />

        {/* Week at a glance */}
        <FadeInView>
          <Card tint="sky" elevated={false}>
            <View style={styles.weekRow}>
              {DISPLAY_ORDER.map((dow) => {
                const open = openDays.includes(dow);
                return (
                  <View key={dow} style={styles.weekDay}>
                    <View
                      style={[
                        styles.weekDot,
                        open
                          ? { backgroundColor: theme.primary, borderColor: theme.primary }
                          : { backgroundColor: theme.surface, borderColor: theme.pastel.sky.border },
                      ]}
                    >
                      {open ? <PawIcon size={14} color={theme.onPrimary} /> : null}
                    </View>
                    <Text style={[type.caption, { color: open ? theme.text : theme.textMuted, marginTop: 4 }]}>
                      {DAY_NAMES[dow].slice(0, 2)}{' '}
                    </Text>
                  </View>
                );
              })}
            </View>
            <Text style={[type.smallStrong, styles.centerText, { color: theme.pastel.sky.fg, marginTop: space.md }]}>
              {openDays.length ? `${openDays.length} open ${openDays.length === 1 ? "day" : "days"} · ${weeklySlots} bookable slots a week` : "No hours yet. Add some below to start receiving bookings."}
            </Text>
          </Card>
        </FadeInView>

        <View style={[styles.infoNote, { backgroundColor: theme.surfaceAlt, borderRadius: radius.md }]}>
          <Ionicons name="information-circle-outline" size={16} color={theme.textSecondary} />
          <Text style={[type.caption, styles.flex, { color: theme.textSecondary }]}>
            Weekly clinic hours in Pakistan time (24-hour HH:MM). Each range is split into bookable slots. Existing bookings are kept when you change hours.
          </Text>
        </View>

        {DISPLAY_ORDER.map((dow, i) => {
          const ranges = schedule[dow] || [];
          const err = ranges.length ? validateDay(ranges) : null;
          return (
            <Card key={dow} index={i + 1}>
              <View style={styles.dayHeader}>
                <Text style={[type.title, styles.flex, { color: theme.text }]}>{DAY_NAMES[dow]}</Text>
                {ranges.length > 0
                  ? <Badge size="sm" status="available" label="OPEN" dot />
                  : <Badge size="sm" status="closed" label="CLOSED" />}
              </View>

              {ranges.length === 0 && (
                <Text style={[type.small, { color: theme.textMuted, marginTop: space.xs }]}>Closed, enjoy the day off 🐾</Text>
              )}

              {ranges.map((r) => {
                const count = slotCount(r);
                return (
                  <Animated.View
                    key={r.key}
                    entering={enter()}
                    exiting={exitFade()}
                    style={[styles.range, { backgroundColor: theme.surfaceAlt, borderColor: theme.border, borderRadius: radius.md }]}
                  >
                    <View style={styles.timeRow}>
                      <TimeField
                        value={r.start_time}
                        onChangeText={(v) => editRange(dow, r.key, { start_time: v })}
                        onBlur={() => normaliseField(dow, r.key, "start_time")}
                        placeholder="09:00"
                        label={`${DAY_NAMES[dow]} start time`}
                      />
                      <Ionicons name="arrow-forward" size={16} color={theme.textMuted} />
                      <TimeField
                        value={r.end_time}
                        onChangeText={(v) => editRange(dow, r.key, { end_time: v })}
                        onBlur={() => normaliseField(dow, r.key, "end_time")}
                        placeholder="13:00"
                        label={`${DAY_NAMES[dow]} end time`}
                      />
                      <View style={styles.flex} />
                      <IconButton
                        name="trash-outline"
                        variant="danger"
                        size="sm"
                        accessibilityLabel={`Remove ${r.start_time}–${r.end_time} on ${DAY_NAMES[dow]}`}
                        onPress={() => removeRange(dow, r.key)}
                      />
                    </View>
                    <View style={styles.slotRow}>
                      <Text style={[type.caption, { color: theme.textSecondary }]}>Slot:{' '}</Text>
                      {SLOT_OPTIONS.map((m) => (
                        <Chip
                          key={m}
                          size="sm"
                          label={`${m}m`}
                          selected={r.slot_minutes === m}
                          onPress={() => editRange(dow, r.key, { slot_minutes: m })}
                          accessibilityLabel={`${m} minute slots`}
                        />
                      ))}
                    </View>
                    <View style={styles.countRow}>
                      <PawIcon size={12} color={count ? theme.primary : theme.textMuted} />
                      <Text style={[type.caption, { color: count ? theme.primary : theme.textMuted }]}>
                        {count} slot{count === 1 ? "" : "s"}{' '}
                      </Text>
                    </View>
                  </Animated.View>
                );
              })}

              {!!err && (
                <Animated.View entering={enter()} style={[styles.error, { backgroundColor: theme.errorSoft, borderRadius: radius.sm }]}>
                  <Ionicons name="alert-circle" size={16} color={theme.error} />
                  <Text style={[type.caption, styles.flex, { color: theme.error }]}>{err}</Text>
                </Animated.View>
              )}

              <View style={styles.dayActions}>
                <Button title="Add hours" icon="add" variant="soft" size="sm" onPress={() => addRange(dow)} />
                {ranges.length > 0 && (
                  <Button title="Copy to Mon–Fri" icon="copy-outline" variant="ghost" size="sm" onPress={() => copyToWeekdays(dow)} />
                )}
              </View>
            </Card>
          );
        })}
      </Screen>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  centerText: { textAlign: "center" },
  selfCenter: { alignSelf: "center" },
  weekRow: { flexDirection: "row", justifyContent: "space-between" },
  weekDay: { alignItems: "center", flex: 1 },
  weekDot: { width: 30, height: 30, borderRadius: 15, borderWidth: 1.5, alignItems: "center", justifyContent: "center" },
  infoNote: { flexDirection: "row", alignItems: "flex-start", gap: 8, padding: 12, marginTop: 6, marginBottom: 6 },
  dayHeader: { flexDirection: "row", alignItems: "center", gap: 8 },
  range: { borderWidth: 1, padding: 10, marginTop: 10 },
  timeRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  timeInput: { borderWidth: 1.5, paddingVertical: 8, paddingHorizontal: 10, width: 76, textAlign: "center", fontSize: 15 },
  slotRow: { flexDirection: "row", alignItems: "center", gap: 6, marginTop: 10, flexWrap: "wrap" },
  countRow: { flexDirection: "row", alignItems: "center", gap: 5, marginTop: 8 },
  error: { flexDirection: "row", alignItems: "center", gap: 8, padding: 10, marginTop: 10 },
  dayActions: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 12 },
});
