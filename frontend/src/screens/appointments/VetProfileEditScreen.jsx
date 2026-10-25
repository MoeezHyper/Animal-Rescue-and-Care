import React, { useEffect, useState } from "react";
import { Text, StyleSheet, ScrollView, TouchableOpacity, ActivityIndicator, Alert, View } from "react-native";
import { useTheme } from "../../context/ThemeContext";
import { useAuth } from "../../context/AuthContext";
import { vetApi } from "../../api/index";
import { Card } from "../../components/Card";
import { Button } from "../../components/Button";
import { Input } from "../../components/Input";

const EMPTY = { specialization: "", clinic_name: "", clinic_address: "", phone: "", bio: "", experience_years: "", consultation_fee: "" };

export default function VetProfileEditScreen({ navigation }) {
  const { theme } = useTheme();
  const { user } = useAuth();
  const [form, setForm] = useState(EMPTY);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [errors, setErrors] = useState({});

  useEffect(() => {
    vetApi.getMyProfile()
      .then((res) => {
        const p = res.data.profile || {};
        setForm(Object.fromEntries(Object.keys(EMPTY).map((k) => [k, p[k] === null || p[k] === undefined ? "" : String(p[k])])));
      })
      .catch((e) => Alert.alert("Error", e.message))
      .finally(() => setLoading(false));
  }, []);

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
    if (!validate()) return;
    setSaving(true);
    try {
      await vetApi.updateMyProfile({
        ...form,
        experience_years: form.experience_years.trim() === "" ? null : Number(form.experience_years),
        consultation_fee: form.consultation_fee.trim() === "" ? null : Number(form.consultation_fee),
      });
      Alert.alert("✅ Saved", "Your public profile has been updated.", [{ text: "OK", onPress: () => navigation.goBack() }]);
    } catch (e) {
      Alert.alert("Error", e.message);
    } finally {
      setSaving(false);
    }
  };

  if (loading) return <View style={[styles.center, { backgroundColor: theme.background }]}><ActivityIndicator color={theme.primary} /></View>;

  return (
    <ScrollView style={{ flex: 1, backgroundColor: theme.background }} contentContainerStyle={styles.container} keyboardShouldPersistTaps="handled">
      <TouchableOpacity onPress={() => navigation.goBack()}>
        <Text style={[styles.back, { color: theme.primary }]}>← Back</Text>
      </TouchableOpacity>
      <Text style={[styles.title, { color: theme.text }]}>👤 My Vet Profile</Text>
      <Text style={[styles.subtitle, { color: theme.textSecondary }]}>Pet owners see this when choosing a vet.</Text>

      <Card>
        <Input label="Specialization" placeholder="e.g. Small animals, Feline medicine" value={form.specialization} onChangeText={set("specialization")} autoCapitalize="words" />
        <Input label="Years of experience" placeholder="e.g. 5" value={form.experience_years} onChangeText={set("experience_years")} keyboardType="number-pad" error={errors.experience_years} />
        <Input label="Consultation fee (Rs)" placeholder="e.g. 1500" value={form.consultation_fee} onChangeText={set("consultation_fee")} keyboardType="decimal-pad" error={errors.consultation_fee} />
        <Input label="About you" placeholder="Short bio, qualifications…" value={form.bio} onChangeText={set("bio")} multiline numberOfLines={4} autoCapitalize="sentences" error={errors.bio} />
      </Card>
      <Card>
        <Input label="Clinic name" placeholder="e.g. Happy Paws Clinic" value={form.clinic_name} onChangeText={set("clinic_name")} autoCapitalize="words" />
        <Input label="Clinic address" placeholder="Street, area, city" value={form.clinic_address} onChangeText={set("clinic_address")} multiline numberOfLines={2} autoCapitalize="words" />
        <Input label="Phone" placeholder="+92 300 1234567" value={form.phone} onChangeText={set("phone")} keyboardType="phone-pad" error={errors.phone} />
      </Card>

      <Button title="Save Profile" size="lg" loading={saving} onPress={save} style={{ marginTop: 8 }} />
      <Button title="👁️ Preview public profile" variant="ghost" style={{ marginTop: 10 }} onPress={() => navigation.navigate("VetProfile", { vetId: user?.id })} />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { padding: 20, paddingTop: 60, paddingBottom: 40 },
  center: { flex: 1, alignItems: "center", justifyContent: "center" },
  back: { fontSize: 15, fontWeight: "600", marginBottom: 12 },
  title: { fontSize: 24, fontWeight: "800" },
  subtitle: { fontSize: 14, marginTop: 4, marginBottom: 12 },
});
