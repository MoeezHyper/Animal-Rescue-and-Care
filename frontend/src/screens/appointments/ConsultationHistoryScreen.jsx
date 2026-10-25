import React, { useCallback, useState } from "react";
import { View, Text, StyleSheet, ScrollView, TouchableOpacity, ActivityIndicator, RefreshControl } from "react-native";
import { useFocusEffect } from "@react-navigation/native";
import { useTheme } from "../../context/ThemeContext";
import { appointmentApi } from "../../api/index";
import { Card } from "../../components/Card";
import { formatDate } from "../../utils/appointmentFormat";

// Params: { petId?, petName? } — without petId shows all of the caller's consultations.
export default function ConsultationHistoryScreen({ navigation, route }) {
  const { theme } = useTheme();
  const { petId, petName } = route.params || {};
  const [history, setHistory] = useState([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState(null);
  const [expanded, setExpanded] = useState(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const res = await appointmentApi.getHistory(petId);
      setHistory(res.data.history || []);
    } catch (e) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  }, [petId]);

  useFocusEffect(useCallback(() => { load(); }, [load]));
  const onRefresh = async () => { setRefreshing(true); await load(); setRefreshing(false); };

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: theme.background }}
      contentContainerStyle={styles.container}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={theme.primary} />}
    >
      <TouchableOpacity onPress={() => navigation.goBack()}>
        <Text style={[styles.back, { color: theme.primary }]}>← Back</Text>
      </TouchableOpacity>
      <Text style={[styles.title, { color: theme.text }]}>📚 Consultation History</Text>
      {!!petName && <Text style={[styles.subtitle, { color: theme.textSecondary }]}>🐾 {petName}</Text>}

      {loading ? (
        <ActivityIndicator color={theme.primary} style={{ marginTop: 20 }} />
      ) : error ? (
        <Text style={[styles.empty, { color: theme.error }]}>{error}</Text>
      ) : history.length === 0 ? (
        <Card>
          <Text style={[styles.empty, { color: theme.textSecondary, marginTop: 0 }]}>No completed consultations yet.</Text>
        </Card>
      ) : (
        history.map((h, i) => {
          const open = expanded === h.id || (expanded === null && i === 0);
          return (
            <TouchableOpacity key={h.id} activeOpacity={0.85} onPress={() => setExpanded(open ? "" : h.id)}>
              <View style={styles.timelineRow}>
                <View style={styles.timeline}>
                  <View style={[styles.dot, { backgroundColor: theme.primary }]} />
                  {i < history.length - 1 && <View style={[styles.line, { backgroundColor: theme.border }]} />}
                </View>
                <Card style={{ flex: 1 }}>
                  <View style={styles.cardTop}>
                    <Text style={[styles.date, { color: theme.accent }]}>{formatDate(h.appointment_date)}</Text>
                    <Text style={{ color: theme.textSecondary }}>{open ? "▲" : "▼"}</Text>
                  </View>
                  {!petId && <Text style={[styles.meta, { color: theme.text }]}>🐾 {h.pets?.name}</Text>}
                  <Text style={[styles.meta, { color: theme.textSecondary }]}>🩺 Dr. {h.vet?.name || "—"}</Text>
                  <Text style={[styles.diagnosis, { color: theme.text }]} numberOfLines={open ? undefined : 1}>
                    🩻 {h.diagnosis || "No diagnosis recorded"}
                  </Text>
                  {open && (
                    <View>
                      {!!h.reason && <Field label="Reason" value={h.reason} theme={theme} />}
                      {!!h.prescription && <Field label="💊 Prescription" value={h.prescription} theme={theme} />}
                      {!!h.notes && <Field label="🗒️ Notes" value={h.notes} theme={theme} />}
                      {!!h.follow_up_date && <Field label="📅 Follow-up" value={formatDate(`${h.follow_up_date}T12:00:00`)} theme={theme} />}
                      <TouchableOpacity onPress={() => navigation.navigate("AppointmentDetail", { appointmentId: h.id, appointment: h })}>
                        <Text style={[styles.link, { color: theme.primary }]}>View appointment →</Text>
                      </TouchableOpacity>
                    </View>
                  )}
                </Card>
              </View>
            </TouchableOpacity>
          );
        })
      )}
    </ScrollView>
  );
}

const Field = ({ label, value, theme }) => (
  <View style={{ marginTop: 8 }}>
    <Text style={{ fontSize: 12, fontWeight: "600", color: theme.textSecondary }}>{label}</Text>
    <Text style={{ fontSize: 14, color: theme.text, marginTop: 2, lineHeight: 20 }}>{value}</Text>
  </View>
);

const styles = StyleSheet.create({
  container: { padding: 20, paddingTop: 60, paddingBottom: 40 },
  back: { fontSize: 15, fontWeight: "600", marginBottom: 12 },
  title: { fontSize: 24, fontWeight: "800" },
  subtitle: { fontSize: 14, marginTop: 4, marginBottom: 12 },
  empty: { textAlign: "center", fontSize: 14, marginTop: 20 },
  timelineRow: { flexDirection: "row", alignItems: "stretch" },
  timeline: { width: 20, alignItems: "center", paddingTop: 22 },
  dot: { width: 10, height: 10, borderRadius: 5 },
  line: { width: 2, flex: 1, marginTop: 2 },
  cardTop: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  date: { fontSize: 14, fontWeight: "700" },
  meta: { fontSize: 13, marginTop: 3 },
  diagnosis: { fontSize: 14, fontWeight: "600", marginTop: 6 },
  link: { fontSize: 13, fontWeight: "600", marginTop: 10 },
});
