import React, { useCallback, useEffect, useState } from "react";
import { View, Text, StyleSheet } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useFocusEffect } from "@react-navigation/native";
import Animated, { FadeInDown, useAnimatedStyle, useSharedValue, withSpring } from "react-native-reanimated";
import { useTheme } from "../../context/ThemeContext";
import { appointmentApi } from "../../api/index";
import { Screen, ScreenHeader, Card, Button, Badge, EmptyState, ErrorState, SkeletonList, PawIcon, AnimatedListItem } from "../../ui";
import { formatDate, describeDate } from "../../utils/appointmentFormat";
import { errorMessage, useMountedRef } from "../../utils/screenHelpers";

// Chevron that rotates smoothly when its card opens/closes.
function Chevron({ open }) {
  const { theme, motion } = useTheme();
  const r = useSharedValue(open ? 180 : 0);
  useEffect(() => { r.value = withSpring(open ? 180 : 0, motion.spring); }, [open, r, motion.spring]);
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

// Params: { petId?, petName? } — without petId shows all of the caller's consultations.
export default function ConsultationHistoryScreen({ navigation, route }) {
  const { theme, type, space } = useTheme();
  const { petId, petName } = route.params || {};
  const [history, setHistory] = useState([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState(null);
  const [expanded, setExpanded] = useState(null);
  const mounted = useMountedRef();

  const load = useCallback(async () => {
    setError(null);
    try {
      const res = await appointmentApi.getHistory(petId);
      if (mounted.current) setHistory(res.data.history || []);
    } catch (e) {
      if (mounted.current) setError(errorMessage(e, "Could not load consultation history."));
    } finally {
      if (mounted.current) setLoading(false);
    }
  }, [petId, mounted]);

  useFocusEffect(useCallback(() => { load(); }, [load]));
  const onRefresh = async () => { setRefreshing(true); await load(); if (mounted.current) setRefreshing(false); };
  const retry = () => { setLoading(true); load(); };

  return (
    <Screen refreshing={refreshing} onRefresh={onRefresh}>
      <ScreenHeader
        title="Consultation History"
        emoji="📚"
        tone="sky"
        subtitle={petName ? `🐾 ${petName}` : "Every vet visit, all in one place"}
      />

      {loading ? (
        <SkeletonList count={3} />
      ) : error ? (
        <ErrorState message={error} onRetry={retry} retrying={loading} />
      ) : history.length === 0 ? (
        <EmptyState
          mascot="cat"
          tone="sky"
          title="No completed consultations yet."
          message="Notes from finished vet visits will appear here."
        />
      ) : (
        <View>
          <View style={styles.summary}>
            <PawIcon size={14} color={theme.primary} />
            <Text style={[type.caption, { color: theme.textSecondary }]}>
              {history.length} {history.length === 1 ? "visit" : "visits"} · newest first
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
                        <Text style={[type.small, { color: theme.textSecondary }]} numberOfLines={1}>{h.pets?.name || "Pet"}</Text>
                      </View>
                    )}
                    <View style={[styles.meta, styles.flex]}>
                      <Ionicons name="medkit-outline" size={13} color={theme.textMuted} />
                      <Text style={[type.small, styles.flex, { color: theme.textSecondary }]} numberOfLines={1}>
                        {h.vet?.name ? `Dr. ${h.vet.name}` : "Former vet"}
                      </Text>
                    </View>
                  </View>
                  {!open && !!h.follow_up_date && (
                    <Badge size="sm" tone="butter" icon="calendar-outline" label={`Follow-up ${describeDate(h.follow_up_date).label}`} style={{ marginTop: space.sm }} />
                  )}
                  {open && (
                    <Animated.View entering={FadeInDown.duration(240)} style={[styles.details, { borderTopColor: theme.border }]}>
                      {!!h.reason && <Field icon="document-text-outline" label="Reason" value={h.reason} />}
                      {!!h.prescription && <Field icon="medical-outline" label="Prescription" value={h.prescription} />}
                      {!!h.notes && <Field icon="reader-outline" label="Notes" value={h.notes} />}
                      {!!h.follow_up_date && <Field icon="calendar-outline" label="Follow-up" value={describeDate(h.follow_up_date).label} />}
                      <Button
                        title="View appointment"
                        iconRight="arrow-forward"
                        variant="soft"
                        size="sm"
                        style={{ alignSelf: "flex-start", marginTop: space.sm }}
                        onPress={() => navigation.navigate("AppointmentDetail", { appointmentId: h.id, appointment: h })}
                      />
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
  details: { marginTop: 10, paddingTop: 4, borderTopWidth: StyleSheet.hairlineWidth },
  field: { flexDirection: "row", alignItems: "flex-start", gap: 10, marginTop: 10 },
  fieldIcon: { marginTop: 2 },
});
