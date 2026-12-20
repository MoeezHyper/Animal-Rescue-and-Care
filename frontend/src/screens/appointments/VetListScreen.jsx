import React, { memo, useCallback, useEffect, useState } from "react";
import { View, Text, StyleSheet, Platform } from "react-native";
import { RefreshFlatList } from "../../ui/PawRefresh";
import { Ionicons } from "@expo/vector-icons";
import { useTheme } from "../../context/ThemeContext";
import { vetApi } from "../../api/index";
import { Screen, useScreenPadding, ScreenHeader, Card, Input, Badge, Avatar, EmptyState, ErrorState, SkeletonList, PawIcon } from "../../ui";
import { formatFee } from "../../utils/appointmentFormat";
import { useRegion } from "../../hooks/useRegion";
import { errorMessage } from "../../utils/screenHelpers";
import { useCachedQuery } from "../../hooks/useCachedQuery";
import { qk, TTL } from "../../utils/queryKeys";
import { withDr } from "../../utils/vetName";

function Meta({ icon, label }) {
  const { theme, type } = useTheme();
  return (
    <View style={[styles.meta, { backgroundColor: theme.surfaceAlt }]}>
      <Ionicons name={icon} size={12} color={theme.textSecondary} />
      <Text style={[type.caption, { color: theme.textSecondary }]} numberOfLines={1}>{label}{' '}</Text>
    </View>
  );
}

// Memoised: typing in the search box re-renders the screen, not every row.
// `region` is only there so a currency change re-renders the fee.
// eslint-disable-next-line no-unused-vars
const VetRow = memo(function VetRow({ vet: v, index, onOpen, region }) {
  const { theme, type } = useTheme();
  const fee = formatFee(v.consultation_fee);
  const hasExp = v.experience_years !== null && v.experience_years !== undefined;
  return (
    <Card
      index={index}
      onPress={() => onOpen(v)}
      accessibilityLabel={`Open ${withDr(v.name)}'s profile`}
    >
      <View style={styles.cardRow}>
        <Avatar name={withDr(v.name)} size={54} ring />
        <View style={styles.flex}>
          <Text style={[type.title, { color: theme.text }]} numberOfLines={1}>{withDr(v.name)}</Text>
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
});

const keyExtractor = (v, i) => String(v.id ?? i);

export default function VetListScreen({ navigation, route }) {
  const { theme, type } = useTheme();
  const pad = useScreenPadding();
  // Fees are shown in the user's currency: re-render when it changes.
  const region = useRegion();
  const [query, setQuery] = useState("");
  // Debounced search term: one request per pause in typing, not per keystroke.
  const [term, setTerm] = useState("");

  useEffect(() => {
    const t = setTimeout(() => setTerm(query.trim()), 300);
    return () => clearTimeout(t);
  }, [query]);

  // Cached per search term (only the unfiltered list is persisted to disk).
  // Each term has its own entry, so a slow response for an older term can't
  // replace the results of the current one.
  const {
    data: vetsData,
    error: loadError,
    loading,
    fetching,
    refreshing,
    refresh,
  } = useCachedQuery(
    qk.vets(term),
    () => vetApi.list(term).then((res) => res.data.vets || []),
    { ttl: TTL.vets, persist: !term, keepPreviousData: true },
  );
  const vets = vetsData || [];
  const error = loadError ? errorMessage(loadError, "Could not load vets.") : null;

  // A pet chosen earlier (e.g. on its profile) travels on to the booking.
  const petId = route?.params?.petId;
  const petName = route?.params?.petName;
  const openVet = useCallback(
    (v) => navigation.navigate("VetProfile", { vetId: v.id, vetName: v.name, ...(petId ? { petId, petName } : null) }),
    [navigation, petId, petName],
  );

  const renderVet = useCallback(
    ({ item, index }) => <VetRow vet={item} index={index} onOpen={openVet} region={region} />,
    [openVet, region],
  );

const showCount = !loading && !error && vets.length > 0;

  return (
    <Screen scroll={false} padded={false} edges={[]}>
      <RefreshFlatList
        data={vets}
        keyExtractor={keyExtractor}
        renderItem={renderVet}
        extraData={region}
        initialNumToRender={8}
        maxToRenderPerBatch={8}
        windowSize={9}
        removeClippedSubviews={Platform.OS === "android"}
        contentContainerStyle={pad}
        showsVerticalScrollIndicator={false}
        refreshing={refreshing}
        onRefresh={refresh}
        refreshOffset={pad.paddingTop}
        keyboardShouldPersistTaps="handled"
        ListHeaderComponent={
          <View>
            <ScreenHeader title="Find a vet" tone="sky" subtitle={petName ? `Pick a vet for ${petName}` : "Trusted care, a tap away"} />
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
                  {vets.length} {vets.length === 1 ? "vet" : "vets"} {query.trim() ? "found" : "ready to help"}{' '}
                </Text>
              </View>
            )}
            {/* Skeletons only when nothing is on screen yet; keep earlier results visible otherwise. */}
            {loading && vets.length === 0 && <SkeletonList count={4} />}
            {!!error && (
              <ErrorState compact={vets.length > 0} message={error} onRetry={refresh} retrying={fetching} />
            )}
          </View>
        }
        ListEmptyComponent={
          !loading && !error ? (
            query ? (
              <EmptyState compact emoji="🔍" tone="sky" title="No vets match your search" message="Try a different name, clinic or specialization." />
            ) : (
              <EmptyState compact mascot="cat" tone="sky" title="No vets registered yet" message="Check back soon. New vets are joining all the time." />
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
