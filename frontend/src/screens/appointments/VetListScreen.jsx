import React, { useCallback, useEffect, useRef, useState } from "react";
import { View, Text, StyleSheet, FlatList, RefreshControl } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useTheme } from "../../context/ThemeContext";
import { vetApi } from "../../api/index";
import { Screen, useScreenPadding, ScreenHeader, Card, Input, Badge, Avatar, EmptyState, ErrorState, SkeletonList, PawIcon } from "../../ui";
import { formatFee } from "../../utils/appointmentFormat";
import { errorMessage } from "../../utils/screenHelpers";

function Meta({ icon, label }) {
  const { theme, type } = useTheme();
  return (
    <View style={[styles.meta, { backgroundColor: theme.surfaceAlt }]}>
      <Ionicons name={icon} size={12} color={theme.textSecondary} />
      <Text style={[type.caption, { color: theme.textSecondary }]} numberOfLines={1}>{label}</Text>
    </View>
  );
}

export default function VetListScreen({ navigation }) {
  const { theme, type } = useTheme();
  const pad = useScreenPadding();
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
      if (id === reqId.current) setError(errorMessage(e, "Could not load vets."));
    } finally {
      if (id === reqId.current) setLoading(false);
    }
  }, []);

  // Debounced search
  useEffect(() => {
    const t = setTimeout(() => load(query.trim()), 300);
    return () => clearTimeout(t);
  }, [query, load]);

  // Responses that arrive after unmount are ignored.
  useEffect(() => () => { reqId.current += 1; }, []);

  const onRefresh = async () => {
    setRefreshing(true);
    await load(query.trim());
    setRefreshing(false);
  };

  const renderVet = ({ item: v, index }) => {
    const fee = formatFee(v.consultation_fee);
    const hasExp = v.experience_years !== null && v.experience_years !== undefined;
    return (
      <Card
        index={index}
        onPress={() => navigation.navigate("VetProfile", { vetId: v.id, vetName: v.name })}
        accessibilityLabel={`Open Dr. ${v.name}'s profile`}
      >
        <View style={styles.cardRow}>
          <Avatar name={`Dr. ${v.name}`} size={54} ring />
          <View style={styles.flex}>
            <Text style={[type.title, { color: theme.text }]} numberOfLines={1}>Dr. {v.name}</Text>
            <Text style={[type.smallStrong, { color: theme.pastel.sky.fg }]} numberOfLines={1}>
              {v.specialization || "General veterinarian"}
            </Text>
            {!!v.clinic_name && (
              <View style={styles.clinicRow}>
                <Ionicons name="business-outline" size={13} color={theme.textMuted} />
                <Text style={[type.small, styles.flex, { color: theme.textSecondary }]} numberOfLines={1}>{v.clinic_name}</Text>
              </View>
            )}
            {(hasExp || !!fee) && (
              <View style={styles.metaRow}>
                {hasExp && <Meta icon="ribbon-outline" label={`${v.experience_years} yrs exp.`} />}
                {!!fee && <Meta icon="cash-outline" label={fee} />}
              </View>
            )}
          </View>
          <View style={styles.right}>
            {v.has_availability
              ? <Badge label="BOOKABLE" status="available" size="sm" dot />
              : <Badge label="NO HOURS" status="closed" size="sm" />}
            <Ionicons name="chevron-forward" size={18} color={theme.textMuted} />
          </View>
        </View>
      </Card>
    );
  };

  const showCount = !loading && !error && vets.length > 0;

  return (
    <Screen scroll={false} padded={false} edges={[]}>
      <FlatList
        data={vets}
        keyExtractor={(v, i) => String(v.id ?? i)}
        renderItem={renderVet}
        contentContainerStyle={pad}
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={onRefresh}
            tintColor={theme.primary}
            colors={[theme.primary]}
            progressBackgroundColor={theme.surface}
            progressViewOffset={pad.paddingTop}
          />
        }
        keyboardShouldPersistTaps="handled"
        ListHeaderComponent={
          <View>
            <ScreenHeader title="Find a Vet" emoji="🩺" tone="sky" subtitle="Trusted care, a tap away" />
            <Input
              placeholder="Search by name, specialization or clinic"
              value={query}
              onChangeText={setQuery}
              leftIcon="search"
              autoCapitalize="none"
              returnKeyType="search"
              accessibilityLabel="Search vets"
            />
            {showCount && (
              <View style={styles.countRow}>
                <PawIcon size={14} color={theme.primary} />
                <Text style={[type.caption, { color: theme.textSecondary }]}>
                  {vets.length} {vets.length === 1 ? "vet" : "vets"} {query.trim() ? "found" : "ready to help"}
                </Text>
              </View>
            )}
            {/* Skeletons only when nothing is on screen yet; keep earlier results visible otherwise. */}
            {loading && vets.length === 0 && <SkeletonList count={4} />}
            {!!error && (
              <ErrorState compact={vets.length > 0} message={error} onRetry={() => { setLoading(true); load(query.trim()); }} retrying={loading} />
            )}
          </View>
        }
        ListEmptyComponent={
          !loading && !error ? (
            query ? (
              <EmptyState compact emoji="🔍" tone="sky" title="No vets match your search" message="Try a different name, clinic or specialization." />
            ) : (
              <EmptyState compact mascot="cat" tone="sky" title="No vets registered yet" message="Check back soon — new vets are joining all the time." />
            )
          ) : null
        }
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  cardRow: { flexDirection: "row", alignItems: "center", gap: 14 },
  clinicRow: { flexDirection: "row", alignItems: "center", gap: 5, marginTop: 3 },
  metaRow: { flexDirection: "row", flexWrap: "wrap", gap: 6, marginTop: 8 },
  meta: { flexDirection: "row", alignItems: "center", gap: 4, paddingVertical: 3, paddingHorizontal: 8, borderRadius: 999 },
  right: { alignItems: "flex-end", justifyContent: "space-between", alignSelf: "stretch", gap: 8 },
  countRow: { flexDirection: "row", alignItems: "center", gap: 6, marginTop: 2, marginBottom: 4, marginLeft: 2 },
});
