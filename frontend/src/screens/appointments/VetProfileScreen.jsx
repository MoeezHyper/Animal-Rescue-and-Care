import React from "react";
import { View, Text, StyleSheet, Linking, Alert } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useTheme } from "../../context/ThemeContext";
import { useAuth } from "../../context/AuthContext";
import { vetApi } from "../../api/index";
import {
  Screen, ScreenHeader, Card, Button, Badge, Avatar, StatCard, ListRow, Divider, EmptyState, ErrorState,
  FullScreenLoader, FadeInView, PawIcon,
} from "../../ui";
import { DAY_NAMES, formatClockTime, formatFee, deviceDiffersFrom } from "../../utils/appointmentFormat";
import { gmtLabel, weekdayIn, zoneLabel } from "../../utils/timeZone";
import { telUri } from "../../utils/phone";
import { useRegion } from "../../hooks/useRegion";
import { errorMessage } from "../../utils/screenHelpers";
import { formatRsShort } from "../../utils/donationFormat";
import { useCachedQuery } from "../../hooks/useCachedQuery";
import { qk, TTL } from "../../utils/queryKeys";
import { withDr } from "../../utils/vetName";

const DISPLAY_ORDER = [1, 2, 3, 4, 5, 6, 0]; // Monday first
const KARACHI = "Asia/Karachi";

/** "Hours are Pakistan time (PKT)." or "Hours are London time (GMT+0)." */
const hoursNote = (tz) => (tz === KARACHI ? "Hours are Pakistan time (PKT)." : `Hours are ${zoneLabel(tz)} (${gmtLabel(tz)}).`);

function CardHeading({ icon, title }) {
  const { theme, type } = useTheme();
  return (
    <View style={styles.heading}>
      <View style={[styles.headingIcon, { backgroundColor: theme.pastel.sky.bg }]}>
        <Ionicons name={icon} size={15} color={theme.pastel.sky.fg} />
      </View>
      <Text style={[type.title, styles.flex, { color: theme.text }]}>{title}</Text>
    </View>
  );
}

export default function VetProfileScreen({ navigation, route }) {
  const { theme, type, space, radius } = useTheme();
  const { role, user } = useAuth();
  // Re-render when the user changes currency (the fee).
  useRegion();
  const vetId = route.params?.vetId;
  const petId = route.params?.petId;
  const petName = route.params?.petName;
  // Cached per vet; refetched on focus once older than the TTL, and after the
  // vet edits their own profile / hours (invalidateVetQueries).
  const { data, error: loadError, loading: firstLoad, refreshing, refresh } = useCachedQuery(
    vetId ? qk.vet(vetId) : null,
    () => vetApi.getOne(vetId).then((res) => res.data.vet || null),
    { ttl: TTL.vet },
  );
  const vet = data || null;
  const loading = !!vetId && firstLoad;
  const error = !vetId
    ? "This vet profile is not available."
    : loadError
      ? (loadError.status === 404 ? "This vet profile is not available." : errorMessage(loadError, "Could not load this vet."))
      : null;

  const onRefresh = refresh;
  const retry = refresh;

  const openMap = async () => {
    const q = [vet.clinic_name, vet.clinic_address].filter(Boolean).join(", ");
    const url = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(q)}`;
    try {
      await Linking.openURL(url);
    } catch (e) {
      Alert.alert("Could not open maps", vet.clinic_address || "");
    }
  };

  const callPhone = () => {
    const uri = telUri(vet.phone);
    if (!uri) return Alert.alert("Phone", String(vet.phone));
    return Linking.openURL(uri).catch(() => Alert.alert("Phone", String(vet.phone)));
  };

  if (loading) return <FullScreenLoader message="Fetching the vet's profile…" />;

  if (!vet) {
    return (
      <Screen pattern>
        <ScreenHeader title="Vet profile" compact />
        <EmptyState
          mascot="oops"
          title="Oops! Ruff moment."
          message={error || "Vet not found"}
          action={vetId ? { label: "Try again", icon: "refresh", variant: "secondary", onPress: retry } : undefined}
        />
      </Screen>
    );
  }

  const byDay = DAY_NAMES.map((name, dow) => ({
    name,
    dow,
    ranges: (vet.availability || []).filter((a) => a.day_of_week === dow),
  }));
  const isSelf = vet.id === user?.id;
  const canBook = vet.has_availability && !isSelf && role !== "vet";
  // Hours are in the vet's own zone (Pakistan time for vets who never set one).
  const vetTz = vet.time_zone || KARACHI;
  const today = weekdayIn(vetTz);
  const fee = formatFee(vet.consultation_fee);
  const hasClinicRows = !!vet.clinic_address || !!vet.phone || !!vet.email;

  const footer = canBook ? (
    <Button
      title={petName ? `Book a visit for ${petName}` : "Book a vet visit"}
      icon="calendar"
      size="lg"
      fullWidth
      onPress={() => navigation.navigate("BookAppointment", {
        vetId: vet.id,
        vetName: vet.name,
        fee: vet.consultation_fee,
        timeZone: vetTz,
        // A pet chosen earlier travels on to the booking.
        ...(petId ? { petId, petName } : null),
      })}
    />
  ) : null;

  return (
    <Screen refreshing={refreshing} onRefresh={onRefresh} footer={footer}>
      <ScreenHeader title="Vet profile" compact />

      {!!error && <ErrorState compact message={error} onRetry={onRefresh} retrying={refreshing} />}

      <FadeInView>
        <Card tint="sky" elevated={false} style={styles.hero}>
          <View style={styles.heroPaw} pointerEvents="none">
            <PawIcon size={64} color={theme.pastel.sky.fg} style={{ opacity: 0.08 }} />
          </View>
          <Avatar name={withDr(vet.name)} size={88} ring />
          <Text style={[type.h2, styles.center, { color: theme.text, marginTop: space.md }]}>{withDr(vet.name)}{' '}</Text>
          <Text style={[type.bodyStrong, styles.center, { color: theme.pastel.sky.fg }]}>
            {vet.specialization || "General veterinarian"}{' '}
          </Text>
          {!!vet.clinic_name && (
            <View style={styles.heroClinic}>
              <Ionicons name="business-outline" size={14} color={theme.textSecondary} />
              <Text style={[type.small, { color: theme.textSecondary, flexShrink: 1 }]} numberOfLines={1}>{vet.clinic_name}{' '}</Text>
            </View>
          )}
          <View style={{ marginTop: space.md }}>
            {vet.has_availability
              ? <Badge label="BOOKABLE" status="available" dot />
              : <Badge label="NO HOURS" status="closed" />}
          </View>
        </Card>
      </FadeInView>

      <View style={styles.statsRow}>
        <StatCard
          index={1}
          value={vet.experience_years ?? "-"}
          label="Years exp."
          icon="ribbon-outline"
          tone="butter"
          countUp
        />
        <StatCard
          index={2}
          value={fee ? formatRsShort(vet.consultation_fee) : "-"}
          label="Consultation"
          icon="cash-outline"
          tone="peach"
          accessibilityLabel={`Consultation fee: ${fee || "not set"}`}
        />
      </View>

      {!!vet.bio && (
        <Card index={3}>
          <CardHeading icon="document-text-outline" title="About" />
          <Text style={[type.body, { color: theme.textSecondary }]}>{vet.bio}</Text>
        </Card>
      )}

      <Card index={4} padding={hasClinicRows ? 4 : undefined}>
        <View style={hasClinicRows ? styles.headingPad : null}>
          <CardHeading icon="business-outline" title="Clinic" />
          <Text style={[type.bodyStrong, { color: vet.clinic_name ? theme.text : theme.textSecondary, marginBottom: hasClinicRows ? 2 : 0 }]}>
            {vet.clinic_name || "Clinic not specified"}
          </Text>
        </View>
        {!!vet.clinic_address && (
          <ListRow icon="location-outline" tone="sky" title="Open in Maps" subtitle={vet.clinic_address} onPress={openMap}
            accessibilityLabel={`Open ${vet.clinic_address} in Maps`} />
        )}
        {!!vet.clinic_address && !!vet.phone && <Divider inset />}
        {!!vet.phone && (
          <ListRow icon="call-outline" tone="mint" title={String(vet.phone)} subtitle="Tap to call" onPress={callPhone}
            accessibilityLabel={`Call ${vet.phone}`} />
        )}
        {(!!vet.clinic_address || !!vet.phone) && !!vet.email && <Divider inset />}
        {!!vet.email && <ListRow icon="mail-outline" tone="lavender" title={vet.email} />}
      </Card>

      <Card index={5}>
        <CardHeading icon="time-outline" title="Hours" />
        {DISPLAY_ORDER.map((dow, i) => {
          const d = byDay[dow];
          const isToday = dow === today;
          return (
            <View
              key={d.name}
              style={[
                styles.dayRow,
                i > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.border },
                isToday && { backgroundColor: theme.primaryLight, borderRadius: radius.sm, borderTopWidth: 0 },
              ]}
            >
              <View style={styles.dayNameWrap}>
                <Text style={[isToday ? type.smallStrong : type.small, { color: isToday ? theme.primary : theme.text }]}>
                  {d.name.slice(0, 3)}
                </Text>
                {isToday && <Text style={[type.caption, { color: theme.primary, fontSize: 11 }]}>Today</Text>}
              </View>
              <View style={styles.pills}>
                {d.ranges.length ? (
                  d.ranges.map((r) => (
                    <Badge
                      key={`${r.start_time}-${r.end_time}`}
                      tone="mint"
                      label={`${formatClockTime(r.start_time)} – ${formatClockTime(r.end_time)}`}
                    />
                  ))
                ) : (
                  <View style={[styles.closedPill, { backgroundColor: theme.surfaceAlt }]}>
                    <Text style={[type.caption, { color: theme.textMuted }]}>Closed{' '}</Text>
                  </View>
                )}
              </View>
            </View>
          );
        })}
        <View style={[styles.note, { backgroundColor: theme.surfaceAlt, borderRadius: radius.sm }]}>
          <Ionicons name="information-circle-outline" size={15} color={theme.textSecondary} />
          <Text style={[type.caption, styles.flex, { color: theme.textSecondary }]}>
            {hoursNote(vetTz)}{deviceDiffersFrom(vetTz) ? " Booking slots are shown in your time zone." : ""}
          </Text>
        </View>
      </Card>

      {!canBook && (
        <FadeInView delay={160}>
          <View style={[styles.info, { backgroundColor: theme.surfaceAlt, borderRadius: radius.md }]}>
            <Ionicons name={isSelf ? "eye-outline" : "information-circle-outline"} size={18} color={theme.textSecondary} />
            <Text style={[type.small, styles.flex, { color: theme.textSecondary }]}>
              {isSelf ? "This is your public profile." : role === "vet" ? "Vets cannot book appointments." : "This vet hasn't published their hours yet."}
            </Text>
          </View>
        </FadeInView>
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  center: { textAlign: "center" },
  hero: { alignItems: "center", paddingVertical: 24, overflow: "hidden" },
  heroPaw: { position: "absolute", top: 10, right: 14, transform: [{ rotate: "18deg" }] },
  heroClinic: { flexDirection: "row", alignItems: "center", gap: 5, marginTop: 6, maxWidth: "90%" },
  statsRow: { flexDirection: "row", gap: 12 },
  heading: { flexDirection: "row", alignItems: "center", gap: 10, marginBottom: 10 },
  headingIcon: { width: 30, height: 30, borderRadius: 10, alignItems: "center", justifyContent: "center" },
  headingPad: { paddingHorizontal: 12, paddingTop: 12 },
  dayRow: { flexDirection: "row", alignItems: "center", paddingVertical: 9, paddingHorizontal: 8, gap: 12 },
  dayNameWrap: { width: 44 },
  pills: { flex: 1, flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", gap: 6 },
  closedPill: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: 999 },
  note: { flexDirection: "row", alignItems: "flex-start", gap: 6, padding: 10, marginTop: 10 },
  info: { flexDirection: "row", alignItems: "center", gap: 10, padding: 14, marginTop: 12 },
});
