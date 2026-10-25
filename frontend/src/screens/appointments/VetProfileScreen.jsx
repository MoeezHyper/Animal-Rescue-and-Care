import React, { useCallback, useState } from "react";
import { View, Text, StyleSheet, ScrollView, TouchableOpacity, ActivityIndicator, Linking, Alert, RefreshControl } from "react-native";
import { useFocusEffect } from "@react-navigation/native";
import { useTheme } from "../../context/ThemeContext";
import { useAuth } from "../../context/AuthContext";
import { vetApi } from "../../api/index";
import { Card } from "../../components/Card";
import { Button } from "../../components/Button";
import { DAY_NAMES, formatClockTime, formatFee, deviceDiffersFromClinic } from "../../utils/appointmentFormat";

export default function VetProfileScreen({ navigation, route }) {
  const { theme } = useTheme();
  const { role, user } = useAuth();
  const vetId = route.params?.vetId;
  const [vet, setVet] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const res = await vetApi.getOne(vetId);
      setVet(res.data.vet);
    } catch (e) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  }, [vetId]);

  useFocusEffect(useCallback(() => { load(); }, [load]));

  const openMap = async () => {
    const q = [vet.clinic_name, vet.clinic_address].filter(Boolean).join(", ");
    const url = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(q)}`;
    try {
      await Linking.openURL(url);
    } catch (e) {
      Alert.alert("Could not open maps", vet.clinic_address);
    }
  };

  const callPhone = () => Linking.openURL(`tel:${String(vet.phone).replace(/[^\d+]/g, "")}`).catch(() => {});

  if (loading) {
    return (
      <View style={[styles.center, { backgroundColor: theme.background }]}>
        <ActivityIndicator color={theme.primary} />
      </View>
    );
  }

  // Group weekly hours by day
  const byDay = DAY_NAMES.map((name, dow) => ({
    name,
    ranges: (vet?.availability || []).filter((a) => a.day_of_week === dow),
  }));
  const isSelf = vet?.id === user?.id;
  const canBook = vet?.has_availability && !isSelf && role !== "vet";

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: theme.background }}
      contentContainerStyle={styles.container}
      refreshControl={<RefreshControl refreshing={false} onRefresh={load} tintColor={theme.primary} />}
    >
      <TouchableOpacity onPress={() => navigation.goBack()}>
        <Text style={[styles.back, { color: theme.primary }]}>← Back</Text>
      </TouchableOpacity>

      {error || !vet ? (
        <Text style={[styles.empty, { color: theme.error }]}>{error || "Vet not found"}</Text>
      ) : (
        <>
          <View style={styles.header}>
            <View style={[styles.avatar, { backgroundColor: theme.primaryLight }]}>
              <Text style={{ fontSize: 34 }}>🩺</Text>
            </View>
            <Text style={[styles.name, { color: theme.text }]}>Dr. {vet.name}</Text>
            <Text style={[styles.spec, { color: theme.accent }]}>{vet.specialization || "General veterinarian"}</Text>
          </View>

          <View style={styles.statsRow}>
            <Card style={styles.statCard}>
              <Text style={styles.statEmoji}>⭐</Text>
              <Text style={[styles.statNum, { color: theme.text }]}>{vet.experience_years ?? "—"}</Text>
              <Text style={[styles.statLabel, { color: theme.textSecondary }]}>Years exp.</Text>
            </Card>
            <Card style={styles.statCard}>
              <Text style={styles.statEmoji}>💵</Text>
              <Text style={[styles.statNum, { color: theme.text, fontSize: 16 }]}>{formatFee(vet.consultation_fee) || "—"}</Text>
              <Text style={[styles.statLabel, { color: theme.textSecondary }]}>Consultation</Text>
            </Card>
          </View>

          {!!vet.bio && (
            <Card>
              <Text style={[styles.section, { color: theme.text }]}>📝 About</Text>
              <Text style={[styles.body, { color: theme.textSecondary }]}>{vet.bio}</Text>
            </Card>
          )}

          <Card>
            <Text style={[styles.section, { color: theme.text }]}>🏥 Clinic</Text>
            <Text style={[styles.bodyStrong, { color: theme.text }]}>{vet.clinic_name || "Clinic not specified"}</Text>
            {!!vet.clinic_address && (
              <TouchableOpacity onPress={openMap}>
                <Text style={[styles.body, { color: theme.textSecondary }]}>📍 {vet.clinic_address}</Text>
                <Text style={[styles.link, { color: theme.primary }]}>Open in Maps →</Text>
              </TouchableOpacity>
            )}
            {!!vet.phone && (
              <TouchableOpacity onPress={callPhone}>
                <Text style={[styles.link, { color: theme.primary }]}>📞 {vet.phone}</Text>
              </TouchableOpacity>
            )}
            <Text style={[styles.body, { color: theme.textSecondary }]}>✉️ {vet.email}</Text>
          </Card>

          <Card>
            <Text style={[styles.section, { color: theme.text }]}>🕒 Weekly Hours</Text>
            {byDay.map((d) => (
              <View key={d.name} style={[styles.dayRow, { borderBottomColor: theme.border }]}>
                <Text style={[styles.dayName, { color: theme.text }]}>{d.name}</Text>
                <Text style={[styles.dayHours, { color: d.ranges.length ? theme.text : theme.textSecondary }]}>
                  {d.ranges.length ? d.ranges.map((r) => `${formatClockTime(r.start_time)} – ${formatClockTime(r.end_time)}`).join("\n") : "Closed"}
                </Text>
              </View>
            ))}
            <Text style={[styles.note, { color: theme.textSecondary }]}>
              Hours are Pakistan time (PKT).{deviceDiffersFromClinic() ? " Booking slots are shown in your device's time zone." : ""}
            </Text>
          </Card>

          {canBook ? (
            <Button
              title="📅 Book Appointment"
              size="lg"
              style={{ marginTop: 12 }}
              onPress={() => navigation.navigate("BookAppointment", { vetId: vet.id, vetName: vet.name, fee: vet.consultation_fee })}
            />
          ) : (
            <Text style={[styles.empty, { color: theme.textSecondary }]}>
              {isSelf ? "This is your public profile." : role === "vet" ? "Vets cannot book appointments." : "This vet hasn't published their hours yet."}
            </Text>
          )}
        </>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { padding: 20, paddingTop: 60, paddingBottom: 40 },
  center: { flex: 1, alignItems: "center", justifyContent: "center" },
  back: { fontSize: 15, fontWeight: "600", marginBottom: 12 },
  header: { alignItems: "center", marginBottom: 16 },
  avatar: { width: 76, height: 76, borderRadius: 38, alignItems: "center", justifyContent: "center", marginBottom: 10 },
  name: { fontSize: 22, fontWeight: "800" },
  spec: { fontSize: 14, fontWeight: "600", marginTop: 4 },
  statsRow: { flexDirection: "row", gap: 10, marginBottom: 6 },
  statCard: { flex: 1, alignItems: "center", paddingVertical: 14 },
  statEmoji: { fontSize: 20, marginBottom: 4 },
  statNum: { fontSize: 20, fontWeight: "800" },
  statLabel: { fontSize: 11, marginTop: 2 },
  section: { fontSize: 15, fontWeight: "700", marginBottom: 8 },
  body: { fontSize: 14, lineHeight: 20, marginTop: 4 },
  bodyStrong: { fontSize: 14, fontWeight: "600" },
  link: { fontSize: 13, fontWeight: "600", marginTop: 6 },
  dayRow: { flexDirection: "row", justifyContent: "space-between", paddingVertical: 8, borderBottomWidth: StyleSheet.hairlineWidth },
  dayName: { fontSize: 14, fontWeight: "600" },
  dayHours: { fontSize: 14, textAlign: "right" },
  note: { fontSize: 12, marginTop: 10, fontStyle: "italic" },
  empty: { textAlign: "center", fontSize: 14, marginTop: 20 },
});
