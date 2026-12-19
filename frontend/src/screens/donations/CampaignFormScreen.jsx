import React, { useCallback, useEffect, useRef, useState } from "react";
import { View, Text, StyleSheet, Alert, Image, KeyboardAvoidingView } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import * as ImagePicker from "expo-image-picker";
import { useTheme } from "../../context/ThemeContext";
import { donationApi } from "../../api/index";
import {
  Screen,
  ScreenHeader,
  Button,
  Input,
  Chip,
  FadeInView,
  AnimatedPressable,
  usePressScale,
  useToast,
} from "../../ui";
import { toneForCategory } from "./donationUi";
import { CATEGORIES, CATEGORY_META, formatRs, isIsoDate, todayIso } from "../../utils/donationFormat";
import { fromPkr, parseAmount, toPkr } from "../../utils/money";
import { useRegion } from "../../hooks/useRegion";
import { KEYBOARD_BEHAVIOR, errorMessage, useMountedRef } from "../../utils/screenHelpers";
import { invalidateDonationQueries } from "../../utils/queryKeys";

const MIN_GOAL = 1000; // PKR, same rule as the server

// A PKR goal as text in the user's currency: PKR unchanged, others rounded
// to whole units from 100 up, else to 2 decimals.
const goalText = (pkr, currency) => {
  if (currency === "PKR") return String(pkr);
  const v = fromPkr(pkr, currency);
  return String(Math.abs(v) >= 100 ? Math.round(v) : Math.round(v * 100) / 100);
};

const STATUSES = [
  { key: "active", label: "🟢 Active", tone: "mint" },
  { key: "completed", label: "✅ Completed", tone: "sky" },
  { key: "closed", label: "⛔ Closed", tone: "rose" },
];

// Params: { campaign? } - present → edit, absent → create. (ngo / admin)
export default function CampaignFormScreen({ navigation, route }) {
  const { theme, type, space, radius } = useTheme();
  const toast = useToast();
  const editing = route.params?.campaign || null;
  // The goal is typed in the user's currency (Settings > Region) and saved in PKR.
  const { currency } = useRegion();
  const converted = currency !== "PKR";
  // Goal text shown when editing started; unchanged text keeps the exact PKR goal.
  const startGoal = useRef(editing ? goalText(editing.goal_amount, currency) : null);
  const [form, setForm] = useState(() => ({
    title: editing?.title || "",
    description: editing?.description || "",
    category: editing?.category || "general",
    goal_amount: startGoal.current ?? "",
    ends_at: editing?.ends_at || "",
    status: editing?.status || "active",
  }));
  const initialForm = useRef(form);
  const [image, setImage] = useState(null);
  const [saving, setSaving] = useState(false);
  const inFlight = useRef(false);
  const allowLeave = useRef(false); // set right before leaving after a successful save
  const mounted = useMountedRef();
  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));

  const isDirty = useCallback(() => {
    const start = initialForm.current;
    return !!image || Object.keys(start).some((k) => start[k] !== form[k]);
  }, [form, image]);

  useEffect(() => navigation.addListener("beforeRemove", (e) => {
    if (allowLeave.current || inFlight.current || !isDirty()) return;
    e.preventDefault();
    Alert.alert(editing ? "Discard your changes?" : "Discard this campaign?", undefined, [
      { text: "Keep editing", style: "cancel" },
      { text: "Discard", style: "destructive", onPress: () => navigation.dispatch(e.data.action) },
    ]);
  }), [navigation, isDirty, editing]);

  const pickImage = async () => {
    try {
      const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!perm.granted) return Alert.alert("Permission needed", "Photo library access is required to add a cover image.");
      const res = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ["images"],
        quality: 0.7,
        allowsEditing: true,
        aspect: [16, 9],
        preferredAssetRepresentationMode: ImagePicker.UIImagePickerPreferredAssetRepresentationMode?.Compatible,
      });
      if (!res.canceled && res.assets?.[0]) {
        const a = res.assets[0];
        setImage({ uri: a.uri, type: a.mimeType || "image/jpeg", name: a.fileName || `campaign-${Date.now()}.jpg` });
      }
    } catch (e) {
      Alert.alert("Gallery unavailable", e?.message || "Could not open the photo library.");
    }
    return undefined;
  };

  const save = async () => {
    if (inFlight.current) return undefined; // double-tap guard
    // Untouched while editing: send the original PKR goal, not a converted round trip.
    const keepGoal = !!editing && startGoal.current !== null && form.goal_amount === startGoal.current;
    const typed = parseAmount(form.goal_amount);
    const goalPkr = keepGoal ? Number(editing.goal_amount) : typed === null ? null : toPkr(typed, currency);
    const goal = keepGoal ? String(editing.goal_amount).replace(/,/g, "").trim() : String(goalPkr);
    if (form.title.trim().length < 3) return Alert.alert("Title needed", "Give the campaign a title (3+ characters).");
    if (goalPkr === null || !Number.isFinite(goalPkr) || goalPkr < MIN_GOAL) return Alert.alert("Invalid goal", `Goal must be at least ${formatRs(MIN_GOAL)}.`);
    const endsChanged = form.ends_at !== (editing?.ends_at || "");
    if (endsChanged && form.ends_at && !isIsoDate(form.ends_at)) return Alert.alert("Invalid date", "End date must be a real date in YYYY-MM-DD format.");
    if (endsChanged && form.ends_at && form.ends_at < todayIso()) return Alert.alert("Invalid date", "End date cannot be in the past.");

    inFlight.current = true;
    setSaving(true);
    try {
      const fd = new FormData();
      fd.append("title", form.title.trim());
      fd.append("description", form.description.trim());
      fd.append("category", form.category);
      fd.append("goal_amount", goal);
      // Only send the end date when it changed (an old past date would fail validation).
      if (endsChanged) fd.append("ends_at", form.ends_at || "");
      if (editing) fd.append("status", form.status);
      if (image) fd.append("image", image);
      const res = editing ? await donationApi.updateCampaign(editing.id, fd) : await donationApi.createCampaign(fd);
      invalidateDonationQueries();
      toast.success(editing ? "Campaign updated" : `"${form.title.trim()}" is now live`);
      const saved = res.data?.campaign;
      allowLeave.current = true;
      if (!mounted.current) return undefined;
      if (editing || !saved?.id) navigation.goBack();
      else navigation.replace("CampaignDetail", { campaignId: saved.id, campaign: saved });
    } catch (e) {
      Alert.alert("Could not save", errorMessage(e));
    } finally {
      inFlight.current = false;
      if (mounted.current) setSaving(false);
    }
    return undefined;
  };


  const coverUri = image?.uri || editing?.image_url || null;

  const footer = (
    <Button
      title={editing ? "Save changes" : "Launch campaign"}
      icon={editing ? "checkmark-circle" : "rocket-outline"}
      onPress={save}
      loading={saving}
      disabled={saving}
      size="lg"
      fullWidth
    />
  );

  return (
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: theme.background }} behavior={KEYBOARD_BEHAVIOR}>
      <Screen keyboard={false} footer={footer}>
        <ScreenHeader
          title={editing ? "Edit campaign" : "New campaign"}
          subtitle={editing ? "Keep supporters in the loop." : "Rally help for animals in need."}
        />

        {/* Cover image */}
        <FadeInView delay={40}>
          {coverUri ? (
            <View>
              <Image source={{ uri: coverUri }} style={[styles.preview, { borderRadius: radius.lg }]} resizeMode="cover" />
              <Button title="Change cover image" icon="image-outline" variant="secondary" size="sm" onPress={pickImage} style={styles.changeBtn} />
            </View>
          ) : (
            <CoverPickerTile onPress={pickImage} />
          )}
        </FadeInView>

        <FadeInView delay={90} style={{ marginTop: space.lg }}>
          <Input label="Title" placeholder="e.g. Winter shelter for street dogs" leftIcon="megaphone-outline" value={form.title} onChangeText={(v) => set("title", v)} autoCapitalize="sentences" />
          <Input label="Description" placeholder="What will the money be used for?" leftIcon="document-text-outline" value={form.description} onChangeText={(v) => set("description", v)} multiline numberOfLines={4} autoCapitalize="sentences" />

          <Text style={[type.smallStrong, styles.label, { color: theme.textSecondary }]}>Category</Text>
          <View style={styles.chips}>
            {CATEGORIES.map((c) => (
              <Chip
                key={c}
                label={`${CATEGORY_META[c].emoji} ${CATEGORY_META[c].label}`}
                selected={form.category === c}
                tone={toneForCategory(c)}
                onPress={() => set("category", c)}
              />
            ))}
          </View>

          <Input
            label={`Goal amount (${converted ? currency : "Rs"})`}
            placeholder={converted ? `e.g. ${Number(fromPkr(150000, currency).toPrecision(2))}` : "e.g. 150000"}
            leftIcon="flag-outline"
            keyboardType="numeric"
            value={form.goal_amount}
            onChangeText={(v) => set("goal_amount", v)}
            hint={`Minimum ${formatRs(MIN_GOAL)}`}
          />
          <Input label="End date (YYYY-MM-DD, optional)" placeholder="Leave blank for no end date" leftIcon="calendar-outline" value={form.ends_at} onChangeText={(v) => set("ends_at", v)} />

          {editing && (
            <>
              <Text style={[type.smallStrong, styles.label, { color: theme.textSecondary }]}>Status</Text>
              <View style={styles.chips}>
                {STATUSES.map((s) => (
                  <Chip key={s.key} label={s.label} selected={form.status === s.key} tone={s.tone} onPress={() => set("status", s.key)} />
                ))}
              </View>
            </>
          )}
        </FadeInView>
      </Screen>
    </KeyboardAvoidingView>
  );
}

// Dashed tile shown before a cover is picked.
function CoverPickerTile({ onPress }) {
  const { theme, type, radius } = useTheme();
  const { animatedStyle, handlers } = usePressScale(0.97);
  const p = theme.pastel.peach;
  return (
    <AnimatedPressable
      onPress={onPress}
      {...handlers}
      accessibilityRole="button"
      accessibilityLabel="Add cover image (optional)"
      style={[styles.pickTile, { borderColor: p.fg, backgroundColor: p.bg, borderRadius: radius.lg }, animatedStyle]}
    >
      <View style={[styles.pickBubble, { backgroundColor: theme.surface }]}>
        <Ionicons name="image-outline" size={26} color={p.fg} />
      </View>
      <Text style={[type.bodyStrong, { color: p.fg }]}>Add cover image (optional){' '}</Text>
      <Text style={[type.caption, { color: theme.textSecondary }]}>A happy face helps a campaign get noticed 🐾{' '}</Text>
    </AnimatedPressable>
  );
}

const styles = StyleSheet.create({
  label: { marginBottom: 8 },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginBottom: 16 },
  preview: { width: "100%", height: 180 },
  changeBtn: { position: "absolute", right: 10, bottom: 10 },
  pickTile: { alignItems: "center", justifyContent: "center", gap: 6, paddingVertical: 24, paddingHorizontal: 16, borderWidth: 1.5, borderStyle: "dashed" },
  pickBubble: { width: 54, height: 54, borderRadius: 27, alignItems: "center", justifyContent: "center", marginBottom: 4 },
});
