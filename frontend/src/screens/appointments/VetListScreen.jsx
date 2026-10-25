import React, { useCallback, useEffect, useRef, useState } from "react";
import { View, Text, StyleSheet, FlatList, TouchableOpacity, ActivityIndicator, RefreshControl } from "react-native";
import { useTheme } from "../../context/ThemeContext";
import { vetApi } from "../../api/index";
import { Card } from "../../components/Card";
import { Input } from "../../components/Input";
import { Badge } from "../../components/Badge";
import { formatFee } from "../../utils/appointmentFormat";

export default function VetListScreen({ navigation }) {
  const { theme } = useTheme();
  const [vets, setVets] = useState([]);
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState(null);
  const reqId = useRef(0);

  const load = useCallback(async (q) => {
    const id = ++reqId.current;
    setError(null);
    try {
      const res = await vetApi.list(q);
      if (id === reqId.current) setVets(res.data.vets || []);
    } catch (e) {
      if (id === reqId.current) setError(e.message);
    } finally {
      if (id === reqId.current) setLoading(false);
    }
  }, []);

  // Debounced search
  useEffect(() => {
    const t = setTimeout(() => load(query.trim()), 300);
    return () => clearTimeout(t);
  }, [query, load]);

  const onRefresh = async () => {
    setRefreshing(true);
    await load(query.trim());
    setRefreshing(false);
  };

  const renderVet = ({ item: v }) => (
    <TouchableOpacity activeOpacity={0.85} onPress={() => navigation.navigate("VetProfile", { vetId: v.id, vetName: v.name })}>
      <Card style={styles.card}>
        <View style={[styles.avatar, { backgroundColor: theme.primaryLight }]}>
          <Text style={styles.avatarText}>🩺</Text>
        </View>
        <View style={{ flex: 1 }}>
          <Text style={[styles.name, { color: theme.text }]}>Dr. {v.name}</Text>
          <Text style={[styles.spec, { color: theme.accent }]}>{v.specialization || "General veterinarian"}</Text>
          {!!v.clinic_name && <Text style={[styles.meta, { color: theme.textSecondary }]}>🏥 {v.clinic_name}</Text>}
          <View style={styles.row}>
            {v.experience_years !== null && v.experience_years !== undefined && (
              <Text style={[styles.meta, { color: theme.textSecondary }]}>⭐ {v.experience_years} yrs exp.</Text>
            )}
            {!!formatFee(v.consultation_fee) && <Text style={[styles.meta, { color: theme.textSecondary }]}>💵 {formatFee(v.consultation_fee)}</Text>}
          </View>
        </View>
        <View style={{ alignItems: "flex-end", gap: 8 }}>
          {v.has_availability ? <Badge label="BOOKABLE" status="available" /> : <Badge label="NO HOURS" status="closed" />}
          <Text style={{ color: theme.textSecondary, fontSize: 18 }}>→</Text>
        </View>
      </Card>
    </TouchableOpacity>
  );

  return (
    <View style={{ flex: 1, backgroundColor: theme.background }}>
      <FlatList
        data={vets}
        keyExtractor={(v) => v.id}
        renderItem={renderVet}
        contentContainerStyle={styles.container}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={theme.primary} />}
        keyboardShouldPersistTaps="handled"
        ListHeaderComponent={
          <View>
            <TouchableOpacity onPress={() => navigation.goBack()}>
              <Text style={[styles.back, { color: theme.primary }]}>← Back</Text>
            </TouchableOpacity>
            <Text style={[styles.title, { color: theme.text }]}>🩺 Find a Vet</Text>
            <Input placeholder="Search by name, specialization or clinic" value={query} onChangeText={setQuery} leftIcon={<Text>🔍</Text>} autoCapitalize="none" />
            {loading && <ActivityIndicator color={theme.primary} style={{ marginVertical: 20 }} />}
            {!!error && <Text style={[styles.empty, { color: theme.error }]}>{error}</Text>}
          </View>
        }
        ListEmptyComponent={
          !loading && !error ? (
            <Text style={[styles.empty, { color: theme.textSecondary }]}>{query ? "No vets match your search" : "No vets registered yet"}</Text>
          ) : null
        }
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { padding: 20, paddingTop: 60, paddingBottom: 40 },
  back: { fontSize: 15, fontWeight: "600", marginBottom: 12 },
  title: { fontSize: 24, fontWeight: "800", marginBottom: 16 },
  card: { flexDirection: "row", alignItems: "center", gap: 12 },
  avatar: { width: 48, height: 48, borderRadius: 24, alignItems: "center", justifyContent: "center" },
  avatarText: { fontSize: 24 },
  name: { fontSize: 16, fontWeight: "700" },
  spec: { fontSize: 13, fontWeight: "600", marginTop: 2 },
  meta: { fontSize: 12, marginTop: 3 },
  row: { flexDirection: "row", gap: 12, flexWrap: "wrap" },
  empty: { textAlign: "center", fontSize: 14, marginTop: 30 },
});
