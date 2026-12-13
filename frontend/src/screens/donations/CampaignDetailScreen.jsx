import React, { useRef, useState } from "react";
import { View, Text, StyleSheet, Alert, Image, Linking, KeyboardAvoidingView, Pressable } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import Animated, { FadeInDown, FadeOut, LinearTransition, ReduceMotion } from "react-native-reanimated";
import * as ImagePicker from "expo-image-picker";
import { useTheme } from "../../context/ThemeContext";
import { donationApi } from "../../api/index";
import {
  Screen,
  BackButton,
  Card,
  Button,
  Input,
  Badge,
  Avatar,
  Divider,
  SectionTitle,
  EmptyState,
  ErrorState,
  Mascot,
  Skeleton,
  SkeletonText,
  FadeInView,
  AnimatedListItem,
  AnimatedPressable,
  usePressScale,
} from "../../ui";
import ProgressBar from "./ProgressBar";
import { CoverArt, CategoryPill, ProgressRing } from "./donationUi";
import { formatRs, formatDate, todayIso, isIsoDate } from "../../utils/donationFormat";
import { KEYBOARD_BEHAVIOR, errorMessage, useMountedRef } from "../../utils/screenHelpers";
import { useCachedQuery } from "../../hooks/useCachedQuery";
import { invalidateDonationQueries, qk, TTL } from "../../utils/queryKeys";
const EMPTY_LIST = [];
// Sections below the donate CTA slide into place when content above them grows/shrinks.
const SECTION_LAYOUT = LinearTransition.springify().damping(20).reduceMotion(ReduceMotion.System);

// Params: { campaignId, campaign? (for instant render) }
export default function CampaignDetailScreen({ navigation, route }) {
  const { theme, type, radius, space } = useTheme();
  const { campaignId } = route.params || {};
  const [showSpend, setShowSpend] = useState(false);
  const [spend, setSpend] = useState({ amount: "", description: "", spent_on: todayIso() });
  const [receiptFile, setReceiptFile] = useState(null);
  const [saving, setSaving] = useState(false);
  const inFlight = useRef(false);
  const mounted = useMountedRef();

  // Cached per campaign (the list's copy renders instantly until it arrives).
  const { data, error: loadError, loading, refreshing, refresh, refetch } = useCachedQuery(
    campaignId ? qk.campaign(campaignId) : null,
    () => donationApi.getCampaign(campaignId).then((res) => ({
      campaign: res.data.campaign,
      donors: res.data.recent_donors || [],
      utilizations: res.data.utilizations || [],
    })),
    { ttl: TTL.campaigns },
  );
  const campaign = data?.campaign || route.params?.campaign || null;
  const donors = data?.donors || EMPTY_LIST;
  const utilizations = data?.utilizations || EMPTY_LIST;
  const error = !campaignId
    ? "This campaign no longer exists."
    : loadError
      ? (loadError.status === 404 ? "This campaign no longer exists." : errorMessage(loadError, "Could not load this campaign."))
      : null;
  const onRefresh = refresh;
  const retry = refresh;

  const pickReceipt = async () => {
    try {
      const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!perm.granted) return Alert.alert("Permission needed", "Photo library access is required to attach a receipt.");
      const res = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ["images"],
        quality: 0.7,
        preferredAssetRepresentationMode: ImagePicker.UIImagePickerPreferredAssetRepresentationMode?.Compatible,
      });
      if (!res.canceled && res.assets?.[0]) {
        const a = res.assets[0];
        setReceiptFile({ uri: a.uri, type: a.mimeType || "image/jpeg", name: a.fileName || `receipt-${Date.now()}.jpg` });
      }
    } catch (e) {
      Alert.alert("Gallery unavailable", e?.message || "Could not open the photo library.");
    }
    return undefined;
  };

  const saveSpend = async () => {
    if (inFlight.current) return undefined; // double-tap guard
    const amount = Number(String(spend.amount).replace(/,/g, ""));
    if (!/^\d+(\.\d{1,2})?$/.test(String(spend.amount).replace(/,/g, "").trim()) || amount <= 0) {
      return Alert.alert("Invalid amount", "Enter the amount spent in rupees.");
    }
    if (amount > (campaign?.available ?? 0)) {
      return Alert.alert("Not enough funds", `Only ${formatRs(campaign?.available ?? 0)} of the raised money is unspent.`);
    }
    if (spend.description.trim().length < 3) return Alert.alert("Description needed", "Describe what the money was spent on.");
    if (spend.spent_on && !isIsoDate(spend.spent_on)) return Alert.alert("Invalid date", "Use YYYY-MM-DD.");
    inFlight.current = true;
    setSaving(true);
    try {
      const fd = new FormData();
      fd.append("amount", String(amount));
      fd.append("description", spend.description.trim());
      if (spend.spent_on) fd.append("spent_on", spend.spent_on);
      if (receiptFile) fd.append("receipt", receiptFile);
      await donationApi.addUtilization(campaign.id, fd);
      invalidateDonationQueries();
      Alert.alert("✅ Recorded", "The spending entry is now visible to donors.");
      if (!mounted.current) return undefined;
      setSpend({ amount: "", description: "", spent_on: todayIso() });
      setReceiptFile(null);
      setShowSpend(false);
      refetch();
    } catch (e) {
      Alert.alert("Could not save", errorMessage(e));
    } finally {
      inFlight.current = false;
      if (mounted.current) setSaving(false);
    }
    return undefined;
  };

  if (loading && !campaign) {
    return (
      <Screen>
        <BackButton onPress={() => navigation.goBack()} style={{ marginBottom: space.lg }} />
        <View accessibilityLabel="Loading campaign">
          <Skeleton height={190} radius={radius.xl} />
          <Skeleton width="30%" height={14} style={{ marginTop: space.lg }} />
          <Skeleton width="80%" height={22} style={{ marginTop: space.sm }} />
          <SkeletonText lines={3} style={{ marginTop: space.lg }} />
          <Skeleton height={150} radius={radius.lg} style={{ marginTop: space.xl }} />
        </View>
      </Screen>
    );
  }
  if (!campaign) {
    return (
      <Screen contentContainerStyle={styles.centerFill}>
        <EmptyState
          mascot="oops"
          tone="rose"
          title="Oops! Ruff moment."
          message={error || "Campaign not found."}
          action={(
            <View style={styles.errorActions}>
              {campaignId ? <Button title="Try again" icon="refresh" onPress={retry} /> : null}
              <Button title="Back" icon="chevron-back" variant="secondary" onPress={() => navigation.goBack()} />
            </View>
          )}
        />
      </Screen>
    );
  }

  const ended = campaign.is_expired && campaign.status === "active";
  const spentPct = campaign.spent_percent ?? 0;

  return (
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: theme.background }} behavior={KEYBOARD_BEHAVIOR}>
      <Screen refreshing={refreshing} onRefresh={onRefresh} keyboard={false}>
        <View style={styles.topRow}>
          <BackButton onPress={() => navigation.goBack()} />
          <Badge status={ended ? "closed" : campaign.status} label={ended ? "ENDED" : undefined} dot />
        </View>

        {!!error && <ErrorState compact message={error} onRetry={refresh} />}

        <FadeInView from="fade">
          <CoverArt
            uri={campaign.image_url}
            category={campaign.category}
            height={campaign.image_url ? 200 : 150}
            radiusStyle={{ borderRadius: radius.xl }}
          >
            <CategoryPill category={campaign.category} onImage={!!campaign.image_url} />
          </CoverArt>
        </FadeInView>

        <FadeInView delay={60} style={{ marginTop: space.lg }}>
          <Text style={[type.h2, { color: theme.text }]}>{campaign.title}</Text>
          {campaign.creator?.name ? (
            <View style={styles.byRow}>
              <Ionicons name="shield-checkmark-outline" size={14} color={theme.primary} />
              <Text style={[type.small, styles.flex, { color: theme.textSecondary }]}>by {campaign.creator.name}</Text>
            </View>
          ) : null}
          {campaign.description ? <Text style={[type.body, { color: theme.text, marginTop: space.md }]}>{campaign.description}</Text> : null}
        </FadeInView>

        {/* Fundraising progress */}
        <Card index={1} style={{ marginTop: space.lg }}>
          <Text style={[type.number, { color: theme.primary }]}>{formatRs(campaign.raised)}</Text>
          <Text style={[type.small, { color: theme.textSecondary, marginBottom: space.md }]}>raised of {formatRs(campaign.goal_amount)} goal</Text>
          <ProgressBar percent={campaign.percent} height={12} showPaw />
          <View style={[styles.statsRow, { borderTopColor: theme.border }]}>
            <Stat label="of goal" value={`${campaign.percent ?? 0}%`} icon="flag-outline" tone="mint" />
            <Stat label="donors" value={campaign.donor_count ?? 0} icon="people-outline" tone="peach" />
            <Stat label="still needed" value={formatRs(campaign.remaining)} icon="hourglass-outline" tone="butter" />
          </View>
          {campaign.ends_at ? (
            <View style={[styles.endsRow, { backgroundColor: theme.surfaceAlt, borderRadius: radius.sm }]}>
              <Ionicons name="calendar-outline" size={15} color={theme.textSecondary} />
              <Text style={[type.small, styles.flex, { color: theme.textSecondary }]}>
                {ended ? "Ended" : "Ends"} {formatDate(campaign.ends_at)}
                {campaign.days_left != null && campaign.days_left >= 0 && !ended ? ` (${campaign.days_left} days left)` : ""}
              </Text>
            </View>
          ) : null}
        </Card>

        {/* Primary action: given room on both sides so it reads on its own. */}
        {campaign.accepting_donations ? (
          <FadeInView delay={140} style={{ marginTop: space.xl }}>
            <Button
              title="Donate to this campaign"
              icon="heart"
              size="lg"
              fullWidth
              onPress={() => navigation.navigate("Donate", { campaign: { id: campaign.id, title: campaign.title } })}
            />
          </FadeInView>
        ) : (
          <Card tint="butter" elevated={false} style={{ marginTop: space.lg }}>
            <View style={styles.inlineRow}>
              <Ionicons name="lock-closed-outline" size={18} color={theme.pastel.butter.fg} />
              <Text style={[type.small, styles.flex, { color: theme.pastel.butter.fg }]}>
                This campaign is no longer accepting donations. You can still give to the general fund.
              </Text>
            </View>
          </Card>
        )}

        {/* Fund utilization */}
        <Section>
          <SectionTitle title="How the money is used" emoji="🧾" subtitle="Every rupee, accounted for" style={styles.sectionTitle} />
          <Card>
            <View style={styles.utilRow}>
              <ProgressRing percent={spentPct} color={theme.pastel.sky.fg} trackColor={theme.pastel.sky.bg}>
                <Text style={[type.h3, { color: theme.text }]}>{spentPct}%{' '}</Text>
                <Text style={[type.caption, { color: theme.textSecondary }]}>utilised{' '}</Text>
              </ProgressRing>
              <View style={styles.legend}>
                <LegendRow color={theme.pastel.sky.fg} label="Spent" value={formatRs(campaign.spent)} />
                <LegendRow color={theme.pastel.mint.fg} label="Available" value={formatRs(campaign.available)} />
                {/* Raised is the total of the two above, so it sits under a rule. */}
                <View style={[styles.legendRule, { backgroundColor: theme.border }]} />
                <LegendRow color={theme.textMuted} label="Raised" value={formatRs(campaign.raised)} />
              </View>
            </View>
            {utilizations.length === 0 ? (
              <>
                <Divider spacing={space.lg} />
                <InlineEmpty
                  icon="receipt-outline"
                  tone="sky"
                  title="No spending recorded yet."
                  message="Updates will appear here as the funds are put to work."
                />
              </>
            ) : null}
          </Card>
          {utilizations.length > 0 ? (
            <View style={styles.timeline}>
              {utilizations.map((u, i) => (
                <AnimatedListItem key={u.id} index={i} style={styles.timelineItem}>
                  <View style={styles.rail}>
                    {/* Lead-in line ties the log to the utilisation card above. */}
                    {i === 0 ? <View style={[styles.lineLead, { backgroundColor: theme.border }]} /> : null}
                    <View style={[styles.dot, { backgroundColor: theme.pastel.sky.fg, borderColor: theme.pastel.sky.bg }]} />
                    {i < utilizations.length - 1 ? <View style={[styles.line, { backgroundColor: theme.border }]} /> : null}
                  </View>
                  <Card style={styles.utilCard}>
                    <View style={styles.utilHead}>
                      <Text style={[type.bodyStrong, styles.flex, { color: theme.text }]}>{u.description}</Text>
                      <Text style={[type.bodyStrong, { color: theme.pastel.sky.fg }]}>{formatRs(u.amount)}{' '}</Text>
                    </View>
                    <Text style={[type.caption, { color: theme.textSecondary, marginTop: 2 }]}>
                      {formatDate(u.spent_on)}{u.recorder?.name ? ` · ${u.recorder.name}` : ""}
                    </Text>
                    {u.receipt_url ? (
                      <Pressable
                        onPress={() => Linking.openURL(u.receipt_url).catch(() => Alert.alert("Could not open", "The receipt could not be opened."))}
                        accessibilityRole="link"
                        accessibilityLabel="View receipt"
                        hitSlop={6}
                        style={({ pressed }) => [styles.receiptLink, { backgroundColor: theme.primaryLight, opacity: pressed ? 0.7 : 1 }]}
                      >
                        <Ionicons name="attach" size={14} color={theme.primary} />
                        <Text style={[type.caption, { color: theme.primary }]}>View receipt{' '}</Text>
                      </Pressable>
                    ) : null}
                  </Card>
                </AnimatedListItem>
              ))}
            </View>
          ) : null}
        </Section>

        {/* Staff tools */}
        {campaign.can_manage && (
          <Section layout={SECTION_LAYOUT}>
            <SectionTitle title="Manage" icon="construct-outline" style={styles.sectionTitle} />
            <View style={styles.manageRow}>
              <Button title="Edit campaign" icon="create-outline" variant="secondary" size="sm" style={styles.flex} onPress={() => navigation.navigate("CampaignForm", { campaign })} />
              <Button
                title={showSpend ? "Cancel" : "Record spending"}
                icon={showSpend ? "close" : "add-circle-outline"}
                variant={showSpend ? "secondary" : "soft"}
                size="sm"
                style={styles.flex}
                disabled={saving}
                onPress={() => setShowSpend((v) => !v)}
              />
            </View>
            {showSpend && (
              <Animated.View
                entering={FadeInDown.springify().damping(18).reduceMotion(ReduceMotion.System)}
                exiting={FadeOut.duration(150).reduceMotion(ReduceMotion.System)}
              >
                <Card>
                  <View style={[styles.availPill, { backgroundColor: theme.pastel.mint.bg }]}>
                    <Ionicons name="wallet-outline" size={15} color={theme.pastel.mint.fg} />
                    <Text style={[type.smallStrong, styles.flex, { color: theme.pastel.mint.fg }]}>Available to spend: {formatRs(campaign.available)}</Text>
                  </View>
                  <Input label="Amount (Rs)" placeholder="e.g. 4500" leftIcon="cash-outline" keyboardType="numeric" value={spend.amount} onChangeText={(v) => setSpend((s) => ({ ...s, amount: v }))} />
                  <Input label="What was it spent on?" placeholder="e.g. Antibiotics and bandages for 5 injured dogs" leftIcon="document-text-outline" value={spend.description} onChangeText={(v) => setSpend((s) => ({ ...s, description: v }))} multiline numberOfLines={2} autoCapitalize="sentences" />
                  <Input label="Date (YYYY-MM-DD)" placeholder={todayIso()} leftIcon="calendar-outline" value={spend.spent_on} onChangeText={(v) => setSpend((s) => ({ ...s, spent_on: v }))} />
                  <AttachTile file={receiptFile} onPress={pickReceipt} />
                  <Button title="Save spending entry" icon="checkmark-circle" onPress={saveSpend} loading={saving} disabled={saving} fullWidth />
                </Card>
              </Animated.View>
            )}
          </Section>
        )}

        {/* Donor wall. Slides (rather than jumps) when the spending form above opens/closes. */}
        <Section layout={SECTION_LAYOUT}>
          <SectionTitle title="Recent supporters" emoji="🙏" style={styles.sectionTitle} />
          {donors.length === 0 ? (
            <Card>
              <View
                style={styles.inlineEmpty}
                accessible
                accessibilityLabel="Be the first to support this campaign! Your kindness could start the ripple."
              >
                <View style={[styles.mascotBlob, { backgroundColor: theme.pastel.rose.bg }]}>
                  <Mascot name="heart" size={44} />
                </View>
                <View style={styles.flex}>
                  <Text style={[type.title, { color: theme.text }]}>Be the first to support this campaign!</Text>
                  <Text style={[type.small, { color: theme.textSecondary, marginTop: 2 }]}>Your kindness could start the ripple.</Text>
                </View>
              </View>
            </Card>
          ) : (
            <Card padding={4}>
              {donors.map((d, i) => {
                const anon = d.name === "Anonymous";
                return (
                  <AnimatedListItem key={d.id || `${d.date}-${d.amount}`} index={i}>
                    {i > 0 ? <Divider inset /> : null}
                    <View style={styles.donorRow}>
                      <Avatar name={anon ? undefined : d.name} emoji={anon ? "🕶️" : undefined} size={40} tone={anon ? "lavender" : undefined} />
                      <View style={styles.flex}>
                        <View style={styles.inlineRow}>
                          <Text style={[type.bodyStrong, styles.shrink, { color: theme.text }]} numberOfLines={1}>{d.name}</Text>
                          {d.is_you ? <Badge label="YOU" tone="mint" size="sm" /> : null}
                        </View>
                        {d.message ? (
                          <Text style={[type.small, styles.quote, { color: theme.textSecondary }]} numberOfLines={2}>“{d.message}”</Text>
                        ) : null}
                      </View>
                      <View style={styles.donorRight}>
                        <Text style={[type.bodyStrong, { color: theme.primary }]}>{formatRs(d.amount)}{' '}</Text>
                        <Text style={[type.caption, { color: theme.textMuted }]}>{formatDate(d.date)}{' '}</Text>
                      </View>
                    </View>
                  </AnimatedListItem>
                );
              })}
            </Card>
          )}
        </Section>
      </Screen>
    </KeyboardAvoidingView>
  );
}

function Stat({ label, value, icon, tone }) {
  const { theme, type } = useTheme();
  const p = theme.pastel[tone];
  return (
    <View style={styles.stat}>
      <View style={[styles.statBubble, { backgroundColor: p.bg }]}>
        <Ionicons name={icon} size={15} color={p.fg} />
      </View>
      <Text style={[type.bodyStrong, { color: theme.text }]} numberOfLines={1} adjustsFontSizeToFit>{value}{' '}</Text>
      <Text style={[type.caption, { color: theme.textSecondary }]}>{label}{' '}</Text>
    </View>
  );
}

// One major block of the page. The gap above it is deliberately larger than the
// gaps between items inside it, so each section reads as its own unit.
function Section({ children, layout }) {
  const { space } = useTheme();
  return (
    <Animated.View layout={layout} style={{ marginTop: space.xxxl }}>
      {children}
    </Animated.View>
  );
}

// Label left, amount right. The short label never truncates; on narrow screens a
// long amount scales its font down to fit instead of squeezing the label.
function LegendRow({ color, label, value }) {
  const { theme, type } = useTheme();
  return (
    <View style={styles.legendRow}>
      <View style={[styles.legendDot, { backgroundColor: color }]} />
      <Text style={[type.small, styles.legendLabel, { color: theme.textSecondary }]} numberOfLines={1}>{label}{' '}</Text>
      <Text
        style={[type.smallStrong, styles.legendValue, { color: theme.text }]}
        numberOfLines={1}
        adjustsFontSizeToFit
        minimumFontScale={0.75}
      >
        {value}{' '}
      </Text>
    </View>
  );
}

// Compact "nothing yet" row that lives inside a card instead of floating on the page.
function InlineEmpty({ icon, tone, title, message }) {
  const { theme, type } = useTheme();
  const p = theme.pastel[tone];
  return (
    <View style={styles.inlineEmpty} accessible accessibilityLabel={`${title} ${message}`}>
      <View style={[styles.emptyBubble, { backgroundColor: p.bg }]}>
        <Ionicons name={icon} size={18} color={p.fg} />
      </View>
      <View style={styles.flex}>
        <Text style={[type.smallStrong, { color: theme.text }]}>{title}</Text>
        <Text style={[type.small, { color: theme.textSecondary, marginTop: 2 }]}>{message}</Text>
      </View>
    </View>
  );
}

// Dashed "attach a receipt" tile; shows a thumbnail once a photo is picked.
function AttachTile({ file, onPress }) {
  const { theme, type, radius } = useTheme();
  const { animatedStyle, handlers } = usePressScale(0.97);
  return (
    <AnimatedPressable
      onPress={onPress}
      {...handlers}
      accessibilityRole="button"
      accessibilityLabel={file ? "Receipt attached — tap to change" : "Attach receipt photo (optional)"}
      style={[
        styles.attach,
        { borderColor: file ? theme.primary : theme.borderStrong, backgroundColor: file ? theme.primaryLight : theme.surfaceAlt, borderRadius: radius.md },
        animatedStyle,
      ]}
    >
      {file ? (
        <Image source={{ uri: file.uri }} style={[styles.thumb, { borderRadius: radius.sm }]} />
      ) : (
        <Ionicons name="camera-outline" size={20} color={theme.textSecondary} />
      )}
      <Text style={[type.smallStrong, styles.flex, { color: file ? theme.primary : theme.text }]}>
        {file ? "Receipt attached — tap to change" : "Attach receipt photo (optional)"}
      </Text>
      <Ionicons name={file ? "checkmark-circle" : "attach"} size={18} color={file ? theme.primary : theme.textMuted} />
    </AnimatedPressable>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  shrink: { flexShrink: 1 },
  centerFill: { justifyContent: "center" },
  errorActions: { gap: 10, alignItems: "stretch", minWidth: 200 },
  topRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: 14 },
  byRow: { flexDirection: "row", alignItems: "center", gap: 5, marginTop: 4 },
  inlineRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  statsRow: { flexDirection: "row", marginTop: 16, paddingTop: 14, borderTopWidth: StyleSheet.hairlineWidth },
  stat: { flex: 1, alignItems: "center", gap: 2, paddingHorizontal: 2 },
  statBubble: { width: 30, height: 30, borderRadius: 15, alignItems: "center", justifyContent: "center", marginBottom: 4 },
  endsRow: { flexDirection: "row", alignItems: "center", gap: 6, marginTop: 14, paddingVertical: 8, paddingHorizontal: 10 },
  utilRow: { flexDirection: "row", alignItems: "center", gap: 18 },
  sectionTitle: { marginTop: 0, marginBottom: 12 },
  legend: { flex: 1, gap: 12 },
  legendRow: { flexDirection: "row", alignItems: "center", gap: 10 },
  legendDot: { width: 10, height: 10, borderRadius: 5 },
  legendLabel: { flexGrow: 1, flexShrink: 0 },
  legendValue: { flexShrink: 1, textAlign: "right" },
  legendRule: { height: StyleSheet.hairlineWidth * 2, marginLeft: 20 },
  inlineEmpty: { flexDirection: "row", alignItems: "center", gap: 12 },
  emptyBubble: { width: 40, height: 40, borderRadius: 20, alignItems: "center", justifyContent: "center" },
  mascotBlob: { width: 60, height: 60, borderRadius: 30, alignItems: "center", justifyContent: "center" },
  timeline: { paddingLeft: 12 },
  lineLead: { position: "absolute", top: -6, left: 7, width: 2, height: 28, borderRadius: 1 },
  timelineItem: { flexDirection: "row", gap: 10 },
  rail: { width: 16, alignItems: "center", paddingTop: 22 },
  dot: { width: 14, height: 14, borderRadius: 7, borderWidth: 3 },
  line: { flex: 1, width: 2, marginTop: 2, marginBottom: -22, borderRadius: 1 },
  utilCard: { flex: 1 },
  utilHead: { flexDirection: "row", alignItems: "flex-start", gap: 10 },
  receiptLink: { flexDirection: "row", alignItems: "center", alignSelf: "flex-start", gap: 4, marginTop: 8, paddingVertical: 4, paddingHorizontal: 10, borderRadius: 999 },
  manageRow: { flexDirection: "row", gap: 10, marginBottom: 8 },
  availPill: { flexDirection: "row", alignItems: "center", gap: 6, paddingVertical: 8, paddingHorizontal: 12, borderRadius: 999, marginBottom: 12 },
  attach: { flexDirection: "row", alignItems: "center", gap: 10, borderWidth: 1.5, borderStyle: "dashed", padding: 12, marginBottom: 14 },
  thumb: { width: 36, height: 36 },
  donorRow: { flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 10, paddingHorizontal: 12 },
  donorRight: { alignItems: "flex-end", gap: 2 },
  quote: { fontStyle: "italic", marginTop: 2 },
});
