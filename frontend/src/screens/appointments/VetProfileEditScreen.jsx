import React, { useCallback, useEffect, useRef, useState } from "react";
import { Text, StyleSheet, Alert, View, KeyboardAvoidingView } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useTheme } from "../../context/ThemeContext";
import { useAuth } from "../../context/AuthContext";
import { vetApi } from "../../api/index";
import { Screen, ScreenHeader, Card, Button, Input, Avatar, SectionTitle, EmptyState, FullScreenLoader, FadeInView, useToast } from "../../ui";
import { formatFee } from "../../utils/appointmentFormat";
import { KEYBOARD_BEHAVIOR, errorMessage, useMountedRef } from "../../utils/screenHelpers";
import { invalidateVetQueries } from "../../utils/queryKeys";

const sameForm = (a, b) => !!a && !!b && Object.keys(EMPTY).every((k) => String(a[k] ?? "").trim() === String(b[k] ?? "").trim());
const EMPTY = { specialization: "", clinic_name: "", clinic_address: "", phone: "", bio: "", experience_years: "", consultation_fee: "" };

export default function VetProfileEditScreen({ navigation }) {
  const { theme, type, space } = useTheme();
  const toast = useToast();
  const { user } = useAuth();
  const [form, setForm] = useState(EMPTY);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [errors, setErrors] = useState({});
  // Saving sends every field, so never offer "Save" over a profile that failed to load.
  const [loadError, setLoadError] = useState(null);
  const mounted = useMountedRef();
  const inFlight = useRef(false);
  // The profile as loaded; anything else is unsaved work. allowLeave skips the
  // question right after a successful save.
  const [saved, setSaved] = useState(null);
  const allowLeave = useRef(false);
  const dirty = !loading && !loadError && !!saved && !sameForm(form, saved);
  const dirtyRef = useRef(false);
  dirtyRef.current = dirty;

  // Leaving with unsaved changes asks first (Back, swipe, tab).
  useEffect(() => navigation.addListener("beforeRemove", (e) => {
    if (allowLeave.current || !dirtyRef.current) return;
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
      const res = await vetApi.getMyProfile();
      const p = res.data.profile || {};
      if (mounted.current) {
        const next = Object.fromEntries(Object.keys(EMPTY).map((k) => [k, p[k] === null || p[k] === undefined ? "" : String(p[k])]));
        setForm(next);
        setSaved(next);
      }
    } catch (e) {
      if (mounted.current) setLoadError(errorMessage(e, "Could not load your profile."));
    } finally {
      if (mounted.current) setLoading(false);
    }
  }, [mounted]);

  useEffect(() => { load(); }, [load]);

  const set = (k) => (v) => setForm((f) => ({ ...f, [k]: v }));

  const validate = () => {
    const e = {};
    if (form.experience_years && !/^\d{1,2}$/.test(form.experience_years.trim())) e.experience_years = "Whole number of years (0–80)";
    if (form.consultation_fee && !/^\d+(\.\d{1,2})?$/.test(form.consultation_fee.trim())) e.consultation_fee = "Enter an amount, e.g. 1500";
    if (form.phone && !/^[+\d][\d\s()-]{4,19}$/.test(form.phone.trim())) e.phone = "Enter a valid phone number";
    if (form.bio.length > 3000) e.bio = "Max 3000 characters";
    setErrors(e);
    return Object.keys(e).length === 0;
  };

  const save = async () => {
    if (inFlight.current || loadError) return;
    if (!validate()) return;
    inFlight.current = true;
    setSaving(true);
    try {
      await vetApi.updateMyProfile({
        ...form,
        experience_years: form.experience_years.trim() === "" ? null : Number(form.experience_years),
        consultation_fee: form.consultation_fee.trim() === "" ? null : Number(form.consultation_fee),
      });
      invalidateVetQueries();
      if (mounted.current) {
        setSaved(form);
        toast.success("Clinic profile saved");
        allowLeave.current = true;
        navigation.goBack();
      }
    } catch (e) {
      Alert.alert("Couldn't save your profile", errorMessage(e));
    } finally {
      inFlight.current = false;
      if (mounted.current) setSaving(false);
    }
  };

  if (loading) return <FullScreenLoader message="Fetching your profile…" />;

  if (loadError) {
    return (
      <Screen pattern>
        <ScreenHeader title="Clinic profile" compact />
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

  const displayName = user?.user_metadata?.full_name || user?.user_metadata?.name || user?.name;
  const previewFee = /^\d+(\.\d{1,2})?$/.test(form.consultation_fee.trim()) ? formatFee(form.consultation_fee.trim()) : null;
  const previewExp = /^\d{1,2}$/.test(form.experience_years.trim()) ? `${form.experience_years.trim()} yrs exp.` : null;

  const footer = <Button title="Save profile" icon="checkmark-circle" size="lg" fullWidth loading={saving} onPress={save} />;

  return (
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: theme.background }} behavior={KEYBOARD_BEHAVIOR}>
      <Screen keyboard={false} footer={footer}>
        <ScreenHeader title="Clinic profile" tone="sky" subtitle="Owners see this when choosing a vet" />

        {/* Live preview of how the profile card reads to owners */}
        <FadeInView>
          <Card tint="sky" elevated={false}>
            <Text style={[type.overline, { color: theme.pastel.sky.fg, marginBottom: space.sm }]}>Live preview</Text>
            <View style={styles.previewRow}>
              <Avatar name={displayName ? `Dr. ${displayName}` : undefined} emoji={displayName ? undefined : "🩺"} size={52} ring />
              <View style={styles.flex}>
                <Text style={[type.title, { color: theme.text }]} numberOfLines={1}>Dr. {displayName || "You"}</Text>
                <Text style={[type.smallStrong, { color: theme.pastel.sky.fg }]} numberOfLines={1}>
                  {form.specialization.trim() || "General veterinarian"}
                </Text>
                {!!form.clinic_name.trim() && (
                  <View style={styles.previewMeta}>
                    <Ionicons name="business-outline" size={13} color={theme.textSecondary} />
                    <Text style={[type.small, styles.flex, { color: theme.textSecondary }]} numberOfLines={1}>{form.clinic_name.trim()}</Text>
                  </View>
                )}
                {(!!previewExp || !!previewFee) && (
                  <Text style={[type.caption, { color: theme.textSecondary, marginTop: 4 }]}>
                    {[previewExp, previewFee].filter(Boolean).join("  ·  ")}
                  </Text>
                )}
              </View>
            </View>
          </Card>
        </FadeInView>

        <SectionTitle title="About you" icon="ribbon-outline" />
        <Card index={1}>
          <Input label="Specialization" placeholder="e.g. Small animals, Feline medicine" leftIcon="medkit-outline" value={form.specialization} onChangeText={set("specialization")} autoCapitalize="words" />
          <Input label="Years of experience" placeholder="e.g. 5" leftIcon="ribbon-outline" value={form.experience_years} onChangeText={set("experience_years")} keyboardType="number-pad" error={errors.experience_years} />
          <Input label="Consultation fee (Rs)" placeholder="e.g. 1500" leftIcon="cash-outline" value={form.consultation_fee} onChangeText={set("consultation_fee")} keyboardType="decimal-pad" error={errors.consultation_fee} />
          <Input
            label="About you"
            placeholder="Short bio, qualifications…"
            value={form.bio}
            onChangeText={set("bio")}
            multiline
            numberOfLines={4}
            autoCapitalize="sentences"
            error={errors.bio}
            hint={`${form.bio.length}/3000`}
          />
        </Card>

        <SectionTitle title="Clinic" icon="business-outline" />
        <Card index={2}>
          <Input label="Clinic name" placeholder="e.g. Happy Paws Clinic" leftIcon="business-outline" value={form.clinic_name} onChangeText={set("clinic_name")} autoCapitalize="words" />
          <Input label="Clinic address" placeholder="Street, area, city" leftIcon="location-outline" value={form.clinic_address} onChangeText={set("clinic_address")} multiline numberOfLines={2} autoCapitalize="words" />
          <Input label="Phone" placeholder="+92 300 1234567" leftIcon="call-outline" value={form.phone} onChangeText={set("phone")} keyboardType="phone-pad" error={errors.phone} />
        </Card>

        {/* The public page shows the saved profile, so offer it only when nothing is unsaved. */}
        {!dirty && (
          <Button
            title="Preview public profile"
            icon="eye-outline"
            variant="ghost"
            fullWidth
            style={{ marginTop: space.md }}
            onPress={() => navigation.navigate("VetProfile", { vetId: user?.id })}
          />
        )}
      </Screen>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  selfCenter: { alignSelf: "center" },
  previewRow: { flexDirection: "row", alignItems: "center", gap: 14 },
  previewMeta: { flexDirection: "row", alignItems: "center", gap: 5, marginTop: 3 },
});
