import React, { useEffect, useState } from "react";
import { View, Text, StyleSheet } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";
import { useTheme } from "../../context/ThemeContext";
import { useAuth } from "../../context/AuthContext";
import { appointmentApi } from "../../api/index";
import { Screen, ScreenHeader, Card, Button, Badge, EmptyState, ErrorState, SkeletonList, PawIcon, AnimatedListItem, enter, timingConfig } from "../../ui";
import { formatDate, formatTime, describeDate, toDateString, relativeLabel, statusFor } from "../../utils/appointmentFormat";
import { syncAppointmentReminders } from "../../utils/appointmentReminders";
import { errorMessage } from "../../utils/screenHelpers";
import { useCachedQuery } from "../../hooks/useCachedQuery";
import { useStaleErrorToast } from "../../hooks/useStaleErrorToast";
import { qk, TTL } from "../../utils/queryKeys";
import { possessive } from "../ai/checks";
import { withDr } from "../../utils/vetName";

// Chevron that rotates smoothly when its card opens/closes.
function Chevron({ open }) {
  const { theme } = useTheme();
  const r = useSharedValue(open ? 180 : 0);
  useEffect(() => { r.value = withTiming(open ? 180 : 0, timingConfig(200)); }, [open, r]);
  const style = useAnimatedStyle(() => ({ transform: [{ rotate: `${r.value}deg` }] }));
  return (
    <Animated.View style={style}>
      <Ionicons name="chevron-down" size={18} color={theme.textMuted} />
    </Animated.View>
  );
}

const Field = ({ icon, label, value }) => {
  const { theme, type } = useTheme();
  return (
    <View style={styles.field}>
      <Ionicons name={icon} size={15} color={theme.primary} style={styles.fieldIcon} />
      <View style={styles.flex}>
        <Text style={[type.caption, { color: theme.textSecondary }]}>{label}</Text>
        <Text style={[type.body, { color: theme.text }]}>{value}</Text>
      </View>
    </View>
  );
};

// Params: { petId?, petName? } - without petId shows all of the caller's consultations.
export default function ConsultationHistoryScreen({ navigation, route }) {
  const { theme, type, space } = useTheme();
  const { role, user } = useAuth();
  const { petId, petName } = route.params || {};
  const [expanded, setExpanded] = useState(null);
  // Owners can book from here for the pet they came from; vets only read.
  const canBook = !!petId && role !== "vet";
  const bookVisit = () => navigation.navigate("VetList", { petId, petName });
  const today = toDateString(new Date());
  // Cached per pet; refetched when stale on focus and after any appointment change.
  const { data, error: loadError, loading, refreshing, refresh } = useCachedQuery(
    qk.appointmentHistory(petId),
    () => appointmentApi.getHistory(petId).then((res) => res.data.history || []),
    { ttl: TTL.appointments },
  );
  // Booked visits that are not finished yet live in the upcoming list, so the
  // pet's page also shows them here (same cache and fetcher as Vet visits).
  const showUpcoming = canBook;
  const upcomingQ = useCachedQuery(qk.appointments("upcoming"), async () => {
    const res = await appointmentApi.getAll({ scope: "upcoming" });
    const list = res.data.appointments || [];
    syncAppointmentReminders(list, user?.id);
    return list;
  }, { ttl: TTL.appointments, enabled: showUpcoming });
  const comingUp = showUpcoming
    ? (upcomingQ.data || []).filter((a) => String(a.pet_id) === String(petId) && (a.status === "pending" || a.status === "confirmed"))
    : [];
  const history = data || [];
  // A failed background refresh keeps the cached visits on screen.
  const error = loadError && !data ? errorMessage(loadError, "Could not load consultation history.") : null;
  useStaleErrorToast(loadError, !!data);
  const onRefresh = () => Promise.all([refresh(), showUpcoming ? upcomingQ.refetch() : null]);
  const retry = refresh;

  return (
    <Screen refreshing={refreshing} onRefresh={onRefresh}>
      <ScreenHeader
        title={petId ? `${possessive(petName)} vet visits` : "Past consultations"}
        tone="sky"
        subtitle={petId ? "Booked visits and the vet's notes" : "Every vet visit, all in one place"}
      />

      {canBook && (
        <Button
          title="Book a vet visit"
          icon="add-circle-outline"
          size="sm"
          variant="secondary"
          style={styles.bookTop}
          onPress={bookVisit}
        />
      )}

      {comingUp.length > 0 && (
        <View style={styles.comingUp}>
          <Text style={[type.smallStrong, styles.comingUpLabel, { color: theme.textSecondary }]}>Coming up</Text>
          {comingUp.map((a) => {
            const status = statusFor(a);
            return (
              <Card
                key={a.id}
                style={styles.upcomingCard}
                onPress={() => navigation.navigate("AppointmentDetail", { appointmentId: a.id, appointment: a })}
                accessibilityLabel={`${possessive(petName)} visit on ${formatDate(a.appointment_date)} at ${formatTime(a.appointment_date)}`}
              >
                <View style={styles.cardTop}>
                  <Text style={[type.smallStrong, styles.flex, { color: theme.pastel.sky.fg }]} numberOfLines={1}>
                    {formatDate(a.appointment_date)} · {formatTime(a.appointment_date)}
                  </Text>
                  <Badge inRow
                    size="sm"
                    dot
                    status={status === "missed" ? "closed" : status}
                    label={status === "missed" ? "NOT CLOSED" : status === "pending" ? "REQUESTED" : undefined}
                  />
                </View>
                <Text style={[type.small, { color: theme.textSecondary, marginTop: 4 }]} numberOfLines={1}>
                  {a.vet?.name ? withDr(a.vet.name) : "Vet"} · {relativeLabel(a.appointment_date)}
                </Text>
              </Card>
            );
          })}
          <Text style={[type.smallStrong, styles.comingUpLabel, { color: theme.textSecondary }]}>Finished visits</Text>
        </View>
      )}

      {loading ? (
        <SkeletonList count={3} />
      ) : error ? (
        <ErrorState message={error} onRetry={retry} retrying={loading} />
      ) : history.length === 0 ? (
        <EmptyState
          mascot="cat"
          tone="sky"
          title="No finished visits yet"
          message={comingUp.length > 0 ? "The vet's notes show here once a visit is done." : "Notes from finished vet visits will appear here."}
          action={canBook && comingUp.length === 0 ? { label: "Book a vet visit", icon: "add-circle-outline", onPress: bookVisit } : undefined}
        />
      ) : (
        <View>
          <View style={styles.summary}>
            <PawIcon size={14} color={theme.primary} />
            <Text style={[type.caption, { color: theme.textSecondary }]}>
              {history.length} {history.length === 1 ? "visit" : "visits"} · newest first{' '}
            </Text>
          </View>
          {history.map((h, i) => {
            const open = expanded === h.id || (expanded === null && i === 0);
            const last = i === history.length - 1;
            return (
              <AnimatedListItem key={h.id} index={i} style={styles.timelineRow}>
                <View style={styles.rail}>
                  <View style={[styles.dot, { backgroundColor: i === 0 ? theme.primary : theme.primaryLight, borderColor: theme.primary }]}>
                    <PawIcon size={11} color={i === 0 ? theme.onPrimary : theme.primary} />
                  </View>
                  {!last && <View style={[styles.line, { backgroundColor: theme.border }]} />}
                </View>
                <Card
                  style={styles.flex}
                  onPress={() => setExpanded(open ? "" : h.id)}
                  accessibilityLabel={`${formatDate(h.appointment_date)}, ${h.diagnosis || "no diagnosis recorded"}. ${open ? "Collapse" : "Expand"}`}
                >
                  <View style={styles.cardTop}>
                    <Text style={[type.smallStrong, styles.flex, { color: theme.pastel.sky.fg }]}>{formatDate(h.appointment_date)}</Text>
                    <Chevron open={open} />
                  </View>
                  <Text style={[type.title, { color: theme.text, marginTop: 4 }]} numberOfLines={open ? undefined : 1}>
                    {h.diagnosis || "No diagnosis recorded"}
                  </Text>
                  <View style={styles.metaRow}>
                    {!petId && (
                      <View style={styles.meta}>
                        <Ionicons name="paw-outline" size={13} color={theme.textMuted} />
                        <Text style={[type.small, { color: theme.textSecondary }]} numberOfLines={1}>{h.pets?.name || "Pet"}{' '}</Text>
                      </View>
                    )}
                    <View style={[styles.meta, styles.flex]}>
                      <Ionicons name="medkit-outline" size={13} color={theme.textMuted} />
                      <Text style={[type.small, styles.flex, { color: theme.textSecondary }]} numberOfLines={1}>
                        {h.vet?.name ? withDr(h.vet.name) : "Former vet"}
                      </Text>
                    </View>
                  </View>
                  {!open && !!h.follow_up_date && (
                    <Badge size="sm" tone="butter" icon="calendar-outline" label={`Follow-up ${describeDate(h.follow_up_date).label}`} style={{ marginTop: space.sm }} />
                  )}
                  {open && (
                    <Animated.View entering={enter()} style={[styles.details, { borderTopColor: theme.border }]}>
                      {!!h.reason && <Field icon="document-text-outline" label="Reason" value={h.reason} />}
                      {!!h.prescription && <Field icon="medical-outline" label="Prescription" value={h.prescription} />}
                      {!!h.notes && <Field icon="reader-outline" label="Notes" value={h.notes} />}
                      {!!h.follow_up_date && <Field icon="calendar-outline" label="Follow-up" value={describeDate(h.follow_up_date).label} />}
                      <View style={styles.detailActions}>
                        <Button
                          title="View appointment"
                          iconRight="arrow-forward"
                          variant="soft"
                          size="sm"
                          onPress={() => navigation.navigate("AppointmentDetail", { appointmentId: h.id, appointment: h })}
                        />
                        {/* The vet asked to see the pet again: book it with the same vet. */}
                        {h.owner_id === user?.id && role !== "vet" && !!h.follow_up_date && h.follow_up_date >= today && !!h.vet_id && (
                          <Button
                            title="Book follow-up"
                            icon="calendar-outline"
                            size="sm"
                            onPress={() => navigation.navigate("BookAppointment", {
                              vetId: h.vet_id,
                              vetName: h.vet?.name,
                              petId: h.pet_id,
                              petName: h.pets?.name || petName,
                            })}
                          />
                        )}
                      </View>
                    </Animated.View>
                  )}
                </Card>
              </AnimatedListItem>
            );
          })}
        </View>
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  summary: { flexDirection: "row", alignItems: "center", gap: 6, marginBottom: 4, marginLeft: 2 },
  timelineRow: { flexDirection: "row", alignItems: "stretch", gap: 10 },
  rail: { width: 24, alignItems: "center", paddingTop: 22 },
  dot: { width: 24, height: 24, borderRadius: 12, borderWidth: 1.5, alignItems: "center", justifyContent: "center" },
  line: { width: 2, flex: 1, marginTop: 4, marginBottom: -18, borderRadius: 1 },
  cardTop: { flexDirection: "row", alignItems: "center", gap: 8 },
  metaRow: { flexDirection: "row", alignItems: "center", gap: 12, marginTop: 6 },
  meta: { flexDirection: "row", alignItems: "center", gap: 5 },
  bookTop: { alignSelf: "flex-start", marginBottom: 8 },
  comingUp: { marginBottom: 4 },
  comingUpLabel: { marginBottom: 6, marginTop: 4, marginLeft: 2 },
  upcomingCard: { marginBottom: 8 },
  detailActions: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 10 },
  details: { marginTop: 10, paddingTop: 4, borderTopWidth: StyleSheet.hairlineWidth },
  field: { flexDirection: "row", alignItems: "flex-start", gap: 10, marginTop: 10 },
  fieldIcon: { marginTop: 2 },
});
