import React, { useCallback, useEffect, useRef, useState } from "react";
import { View, Text, StyleSheet, Alert, KeyboardAvoidingView } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { LinearGradient } from "expo-linear-gradient";
import Animated, { FadeIn, interpolateColor, useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";
import { useTheme } from "../../context/ThemeContext";
import { useAuth } from "../../context/AuthContext";
import { donationApi } from "../../api/index";
import {
  Screen,
  ScreenHeader,
  Card,
  Button,
  Input,
  SegmentedTabs,
  PawIcon,
  PawPattern,
  FadeInView,
  AnimatedPressable,
  usePressScale,
  timingConfig,
  FitText,
} from "../../ui";
import {
  METHOD_META,
  MIN_DONATION,
  amountError,
  amountPresets,
  donationAmountPkr,
  formatRs,
  formatPkr,
  formatCardNumber,
  formatExpiry,
  luhnValid,
  isPkMobile,
  newIdempotencyKey,
} from "../../utils/donationFormat";
import { formatInCurrency, parseAmount } from "../../utils/money";
import { useRegion } from "../../hooks/useRegion";
import { notifyDonationReceived } from "../../utils/donationNotifications";
import { KEYBOARD_BEHAVIOR, errorMessage, useClearErrorsOnEdit, useMountedRef } from "../../utils/screenHelpers";
import { PAGE_AVOIDS_KEYBOARD } from "../../ui/keyboardScroll";
import { invalidateDonationQueries } from "../../utils/queryKeys";
import { PaymentMethodIcon } from "./donationUi";

// Longest the receipt waits for the confirmation notification (first-time
// permission prompt included) before it opens anyway with neutral wording.
const NOTIFY_WAIT_MS = 12000; // permission prompt + presentation check (up to 2 × 3.6 s)

// Params: { campaign: { id, title } | null }  (null → General fund)
export default function DonateScreen({ navigation, route }) {
  const { theme, type, radius, space } = useTheme();
  const { user, role } = useAuth();
  // Test card numbers are for admins demoing the gateway; donors never see them.
  const showTestHelp = role === "admin";
  const campaign = route.params?.campaign || null;
  // Amounts are typed in the user's currency (Settings > Region) and sent in PKR.
  const region = useRegion();
  const currency = region.currency;
  const converted = currency !== "PKR";
  // JazzCash and Easypaisa only work in Pakistan; elsewhere it is card only.
  const walletsAvailable = region.isPakistan;
  // Nothing chosen at start: the donor picks the amount.
  const [amount, setAmount] = useState("");
  const [message, setMessage] = useState("");
  const [anonymous, setAnonymous] = useState(false);
  const [chosenMethod, setMethod] = useState("card");
  const method = walletsAvailable ? chosenMethod : "card";
  const [card, setCard] = useState({ number: "", expiry: "", cvv: "", name: user?.name || user?.user_metadata?.name || "" });
  const [mobile, setMobile] = useState("");
  const [errors, setErrors] = useState({});
  useClearErrorsOnEdit(setErrors, { ...card, amount, mobile });
  const [submitting, setSubmitting] = useState(false);
  const [lastError, setLastError] = useState(null);
  // Same key for every tap of one attempt; renewed after the server answers.
  const idemKey = useRef(newIdempotencyKey());
  const inFlight = useRef(false);
  const allowLeave = useRef(false); // set right before opening the receipt
  const mounted = useMountedRef();

  // Typed details that would be lost by leaving (amount taps are cheap to redo).
  const hasTyped = useCallback(
    () => !!(card.number.trim() || message.trim() || mobile.trim()),
    [card.number, message, mobile],
  );

  // Don't let the user leave (Android back / swipe) while a payment is in flight:
  // the result screen is the only place the outcome is shown. Otherwise ask
  // before throwing away typed details.
  useEffect(() => navigation.addListener("beforeRemove", (e) => {
    if (inFlight.current) {
      e.preventDefault();
      Alert.alert("Payment in progress", "Please wait until the payment finishes.");
      return;
    }
    if (allowLeave.current || !hasTyped()) return;
    e.preventDefault();
    Alert.alert("Discard this donation?", "What you've entered won't be saved.", [
      { text: "Keep editing", style: "cancel" },
      { text: "Discard", style: "destructive", onPress: () => navigation.dispatch(e.data.action) },
    ]);
  }), [navigation, hasTyped]);

  // The campaign closed while the form was open: offer the general fund
  // instead (same screen, typed details kept).
  const switchToGeneralFund = () => {
    setLastError(null);
    navigation.setParams({ campaign: null });
  };

  // '150,50' is 150.50 and '1,500' is 1500 (utils/money parseAmount).
  const typedAmount = String(amount).trim();
  const typedValue = parseAmount(typedAmount);
  const amountPkr = donationAmountPkr(typedAmount);

  const validate = () => {
    const e = {};
    const aErr = amountError(typedAmount);
    if (aErr) e.amount = aErr;
    if (method === "card") {
      if (!luhnValid(card.number)) e.number = "Card number is invalid.";
      const m = card.expiry.match(/^(\d{2})\/(\d{2})$/);
      if (!m || Number(m[1]) < 1 || Number(m[1]) > 12) e.expiry = "Use MM/YY.";
      else {
        const now = new Date();
        const y = 2000 + Number(m[2]);
        if (y < now.getFullYear() || (y === now.getFullYear() && Number(m[1]) < now.getMonth() + 1)) e.expiry = "Card has expired.";
      }
      if (!/^\d{3,4}$/.test(card.cvv)) e.cvv = "3–4 digits.";
      if (card.name.trim().length < 2) e.name = "Name on card is required.";
    } else if (!isPkMobile(mobile)) {
      e.mobile = "Enter a mobile number like 03001234567.";
    }
    setErrors(e);
    return Object.keys(e).length === 0;
  };

  const submit = async () => {
    if (inFlight.current) return; // double-tap guard
    setLastError(null);
    if (!validate()) return;
    inFlight.current = true;
    setSubmitting(true);
    try {
      const payment_details =
        method === "card"
          ? { card_number: card.number.replace(/\s/g, ""), expiry: card.expiry, cvv: card.cvv, card_name: card.name.trim() }
          : { mobile: mobile.trim() };
      const res = await donationApi.create({
        amount: String(amountPkr),
        campaign_id: campaign?.id || null,
        message: message.trim() || undefined,
        is_anonymous: anonymous,
        payment_method: method,
        payment_details,
        idempotency_key: idemKey.current,
      });
      idemKey.current = newIdempotencyKey();
      // Campaign totals and "My donations" changed.
      invalidateDonationQueries();
      const { donation, receipt } = res.data;
      // Clear sensitive fields straight away.
      if (mounted.current) setCard((c) => ({ ...c, number: "", cvv: "" }));
      // Never throws; true only if a notification was really posted, so the
      // receipt screen only claims one was sent when it was. Capped so a
      // permission prompt left open can't hold the receipt back for long.
      const notified = await Promise.race([
        notifyDonationReceived(receipt, { userId: user?.id }),
        new Promise((resolve) => setTimeout(() => resolve(false), NOTIFY_WAIT_MS)),
      ]);
      if (!mounted.current) return;
      inFlight.current = false; // let the replace below pass the beforeRemove guard
      allowLeave.current = true;
      navigation.replace("DonationReceipt", { receipt, donationId: donation?.id, justPaid: true, notified: notified === true });
    } catch (e) {
      // Keep the key after a network error/timeout: the server may have charged,
      // and a retry with the same key returns that result instead of charging twice.
      if (e.status) idemKey.current = newIdempotencyKey();
      const closed = !!campaign && (
        e.status === 404 || (e.status === 400 && /no longer accepting|has ended/i.test(e.message || ""))
      );
      if (closed) {
        invalidateDonationQueries();
        Alert.alert(
          e.status === 404 ? "This campaign was removed" : "This campaign has closed",
          "No money was taken. You can give the same amount to the general fund instead.",
          [
            { text: "Not now", style: "cancel" },
            { text: "Give to the general fund", onPress: switchToGeneralFund },
          ],
        );
      } else if (e.status === 402) {
        if (mounted.current) setLastError(e.message || "Payment was declined.");
        Alert.alert("Payment failed", `${e.message || "Payment was declined."}\n\nNo money was taken. Please check the details or try another method.`);
      } else {
        const msg = errorMessage(e, "Could not complete the donation.");
        // No HTTP status = no answer from the server: the payment may or may not have gone through.
        const hint = e.status ? "" : "\n\nYou can safely tap Donate again. The same payment is never charged twice.";
        if (mounted.current) setLastError(msg);
        Alert.alert("Could not donate", `${msg}${hint}`);
      }
    } finally {
      inFlight.current = false;
      if (mounted.current) setSubmitting(false);
    }
  };

  const setCardField = (k, v) => setCard((c) => ({ ...c, [k]: v }));
  const validAmount = !amountError(typedAmount);
  const butter = theme.pastel.butter;

  const footer = (
    <View>
      {lastError ? (
        <Animated.View entering={FadeIn.duration(200)} style={[styles.errorBanner, { backgroundColor: theme.errorSoft, borderRadius: radius.md }]}>
          <Ionicons name="alert-circle" size={18} color={theme.error} />
          <Text style={[type.smallStrong, styles.flex, { color: theme.error }]}>{lastError}</Text>
        </Animated.View>
      ) : null}
      <Button
        title={submitting ? "Processing…" : `Donate ${validAmount ? formatRs(amountPkr) : ""}`.trim()}
        icon="heart"
        onPress={submit}
        loading={submitting}
        disabled={submitting}
        size="lg"
        fullWidth
      />
      {converted && validAmount ? (
        <Text style={[type.caption, styles.chargedNote, { color: theme.textSecondary }]}>
          Charged as {formatPkr(amountPkr)} (Pakistani rupees)
        </Text>
      ) : null}
    </View>
  );

  return (
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: theme.background }} behavior={KEYBOARD_BEHAVIOR} enabled={PAGE_AVOIDS_KEYBOARD}>
      <Screen keyboard={false} footer={footer}>
        <ScreenHeader
          title="Make a donation"
          onBack={() => { if (!submitting) navigation.goBack(); }}
        />

        {/* Recipient */}
        <FadeInView>
          <Card tint="rose" elevated={false} style={styles.toCard}>
            <View style={[styles.toBubble, { backgroundColor: theme.surface }]}>
              <PawIcon size={26} color={theme.pastel.rose.fg} heart heartColor={theme.surface} />
            </View>
            <View style={styles.flex}>
              <Text style={[type.caption, { color: theme.pastel.rose.fg }]}>To:</Text>
              <Text style={[type.title, { color: theme.text }]} numberOfLines={2}>{campaign?.title || "General fund"}</Text>
            </View>
          </Card>
        </FadeInView>

        {/* Test mode help: admin accounts only */}
        {showTestHelp ? (
        <FadeInView delay={40}>
          <View
            accessibilityRole="alert"
            style={[styles.testBanner, { backgroundColor: theme.warningSoft, borderColor: butter.fg, borderRadius: radius.md }]}
          >
            <View style={styles.inlineRow}>
              <Text style={[type.smallStrong, styles.flex, { color: butter.fg }]}>🧪 TEST MODE: no real money is charged</Text>
            </View>
            <Text style={[type.caption, styles.testText, { color: butter.fg }]}>
              Card: use 4242 4242 4242 4242, any future expiry, any CVV.{"\n"}
              4000 0000 0000 0002 simulates a decline.{"\n"}
              Wallets: any 03XXXXXXXXX number (ending in 0000 fails).
            </Text>
          </View>
        </FadeInView>
        ) : null}

        {/* Amount */}
        <FadeInView delay={80}>
          <Text style={[type.smallStrong, styles.label, { color: theme.textSecondary }]}>Choose amount</Text>
          <View style={styles.presetRow}>
            {amountPresets().map((p) => (
              <AmountTile key={p} value={p} currency={currency} active={typedValue === p} onPress={() => setAmount(String(p))} />
            ))}
          </View>
          <Input
            label={`Or enter a custom amount (${converted ? currency : "Rs"})`}
            placeholder={`Minimum ${formatRs(MIN_DONATION)}`}
            leftIcon="cash-outline"
            keyboardType="decimal-pad"
            value={amount}
            onChangeText={setAmount}
            error={errors.amount}
          />

          <Input
            label="Message (optional)"
            placeholder="Leave a note for the rescue team…"
            leftIcon="chatbubble-ellipses-outline"
            value={message}
            onChangeText={setMessage}
            multiline
            numberOfLines={2}
            autoCapitalize="sentences"
          />

          <AnonToggle value={anonymous} onToggle={() => setAnonymous((v) => !v)} />
        </FadeInView>

        {/* Payment method */}
        <FadeInView delay={120}>
          <Text style={[type.smallStrong, styles.label, { color: theme.textSecondary, marginTop: space.lg }]}>Payment method</Text>
          {walletsAvailable ? (
            <SegmentedTabs
              options={Object.entries(METHOD_META).map(([key, m]) => ({ key, label: m.label, icon: <PaymentMethodIcon method={key} /> }))}
              value={method}
              onChange={(key) => { setMethod(key); setErrors({}); }}
            />
          ) : null}

          <Card>
            {method === "card" ? (
              <Animated.View key="card" entering={FadeIn.duration(220)}>
                <CardPreview number={card.number} name={card.name} expiry={card.expiry} />
                <Input label="Card number" placeholder="1234 5678 9012 3456" leftIcon="card-outline" keyboardType="number-pad" value={card.number} onChangeText={(v) => setCardField("number", formatCardNumber(v))} error={errors.number} />
                <View style={styles.twoCol}>
                  <Input style={styles.flex} label="Expiry" placeholder="MM/YY" leftIcon="calendar-outline" keyboardType="number-pad" value={card.expiry} onChangeText={(v) => setCardField("expiry", formatExpiry(v, card.expiry))} error={errors.expiry} />
                  <Input style={styles.flex} label="CVV" placeholder="123" keyboardType="number-pad" secureTextEntry value={card.cvv} onChangeText={(v) => setCardField("cvv", v.replace(/\D/g, "").slice(0, 4))} error={errors.cvv} />
                </View>
                <Input label="Name on card" placeholder="Full name" leftIcon="person-outline" autoCapitalize="words" value={card.name} onChangeText={(v) => setCardField("name", v)} error={errors.name} />
                <View style={styles.hintRow}>
                  <Ionicons name="lock-closed" size={13} color={theme.primary} />
                  <Text style={[type.caption, styles.flex, { color: theme.textSecondary }]}>Card details go straight to the payment gateway. Only the last 4 digits are kept for your receipt.</Text>
                </View>
              </Animated.View>
            ) : (
              <Animated.View key={method} entering={FadeIn.duration(220)}>
                <Input
                  label={`${METHOD_META[method].label} mobile number`}
                  placeholder="03XXXXXXXXX"
                  leftIcon="phone-portrait-outline"
                  keyboardType="phone-pad"
                  value={mobile}
                  onChangeText={(v) => setMobile(v.replace(/[^\d+\s-]/g, "").slice(0, 15))}
                  error={errors.mobile}
                />
                <View style={styles.hintRow}>
                  <Ionicons name="information-circle" size={14} color={theme.info} />
                  <Text style={[type.caption, styles.flex, { color: theme.textSecondary }]}>
                    {showTestHelp
                      ? `In live mode you would approve the payment in your ${METHOD_META[method].label} app. In test mode it completes instantly.`
                      : `Enter the mobile number linked to your ${METHOD_META[method].label} account.`}
                  </Text>
                </View>
              </Animated.View>
            )}
          </Card>
        </FadeInView>
      </Screen>
    </KeyboardAvoidingView>
  );
}

// Preset amount tile: fill/border cross-fade when selected, subtle press.
function AmountTile({ value, currency, active, onPress }) {
  const { theme, type, radius, motion } = useTheme();
  const { animatedStyle, handlers } = usePressScale(0.96);
  const on = useSharedValue(active ? 1 : 0);
  useEffect(() => {
    on.value = withTiming(active ? 1 : 0, { duration: motion.duration.base });
  }, [active, on, motion.duration.base]);
  const offBg = theme.surface;
  const onBg = theme.primaryLight;
  const offBorder = theme.border;
  const onBorder = theme.primary;
  const fill = useAnimatedStyle(() => ({
    backgroundColor: interpolateColor(on.value, [0, 1], [offBg, onBg]),
    borderColor: interpolateColor(on.value, [0, 1], [offBorder, onBorder]),
  }));
  // PKR: 'Rs 500' exactly as before; other currencies: '$5', '£10'.
  const label = formatInCurrency(value, currency);
  return (
    <AnimatedPressable
      onPress={onPress}
      {...handlers}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected: active }}
      style={[styles.preset, { borderRadius: radius.md }, fill, animatedStyle]}
    >
      {active ? <Ionicons name="heart" size={12} color={theme.primary} style={styles.presetHeart} /> : null}
      <FitText style={[type.button, styles.presetText, { color: active ? theme.primary : theme.text }]}>{label}</FitText>
    </AnimatedPressable>
  );
}

// Checkbox row with an eased tick (no overshoot).
function AnonToggle({ value, onToggle }) {
  const { theme, type, radius, motion } = useTheme();
  const tick = useSharedValue(value ? 1 : 0);
  useEffect(() => {
    tick.value = value ? withTiming(1, timingConfig(150)) : withTiming(0, { duration: motion.duration.fast });
  }, [value, tick, motion.duration.fast]);
  const tickStyle = useAnimatedStyle(() => ({ opacity: tick.value, transform: [{ scale: 0.4 + tick.value * 0.6 }] }));
  const { animatedStyle, handlers } = usePressScale(0.98);
  return (
    <AnimatedPressable
      onPress={onToggle}
      {...handlers}
      accessibilityRole="checkbox"
      accessibilityState={{ checked: value }}
      accessibilityLabel="Donate anonymously"
      style={[styles.anonRow, { backgroundColor: theme.surface, borderColor: value ? theme.primary : theme.border, borderRadius: radius.md }, animatedStyle]}
    >
      <View style={[styles.anonBubble, { backgroundColor: theme.pastel.lavender.bg }]}>
        <Ionicons name="eye-off-outline" size={18} color={theme.pastel.lavender.fg} />
      </View>
      <View style={styles.flex}>
        <Text style={[type.bodyStrong, { color: theme.text }]}>Donate anonymously</Text>
        <Text style={[type.caption, { color: theme.textSecondary }]}>Your name is hidden on the supporters list and from NGO staff.</Text>
      </View>
      <View style={[styles.checkbox, { borderColor: theme.primary, backgroundColor: value ? theme.primary : "transparent" }]}>
        <Animated.View style={tickStyle}>
          <Ionicons name="checkmark" size={15} color={theme.onPrimary} />
        </Animated.View>
      </View>
    </AnimatedPressable>
  );
}

// Live, display-only preview of the card being typed (CVV never shown).
function CardPreview({ number, name, expiry }) {
  const { theme, type, radius } = useTheme();
  const digits = String(number || "").replace(/\s/g, "");
  const masked = (digits + "•".repeat(Math.max(0, 16 - digits.length))).slice(0, Math.max(16, digits.length));
  const grouped = masked.replace(/(.{4})(?=.)/g, "$1 ");
  return (
    <View style={[styles.cardPreview, { borderRadius: radius.lg }]} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <LinearGradient colors={[theme.primary, theme.primaryDark]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={StyleSheet.absoluteFill} />
      <PawPattern color={theme.onPrimary} opacity={0.08} />
      <View style={styles.cardTop}>
        <View style={[styles.chip, { backgroundColor: theme.pastel.butter.bg, borderRadius: radius.xs }]} />
        <PawIcon size={26} color={theme.onPrimary} heart heartColor={theme.primary} />
      </View>
      <FitText style={[type.h3, styles.cardNumber, { color: theme.onPrimary }]}>{grouped}</FitText>
      <View style={styles.cardBottom}>
        <View style={styles.flex}>
          <Text style={[type.caption, { color: theme.onPrimary, opacity: 0.75 }]}>Card holder</Text>
          <Text style={[type.smallStrong, { color: theme.onPrimary }]} numberOfLines={1}>{name?.trim() ? name.trim().toUpperCase() : "YOUR NAME"}</Text>
        </View>
        <View>
          <Text style={[type.caption, { color: theme.onPrimary, opacity: 0.75 }]}>Expires{' '}</Text>
          <Text style={[type.smallStrong, { color: theme.onPrimary }]}>{expiry || "MM/YY"}{' '}</Text>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  inlineRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  toCard: { flexDirection: "row", alignItems: "center", gap: 12, marginTop: 0 },
  toBubble: { width: 46, height: 46, borderRadius: 23, alignItems: "center", justifyContent: "center" },
  testBanner: { borderWidth: 1.5, borderStyle: "dashed", padding: 12, marginTop: 12, marginBottom: 16 },
  testText: { marginTop: 6, lineHeight: 18 },
  label: { marginBottom: 8 },
  presetRow: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginBottom: 12 },
  preset: { flexGrow: 1, flexBasis: "22%", minHeight: 52, paddingVertical: 12, paddingHorizontal: 6, borderWidth: 1.5, alignItems: "center", justifyContent: "center" },
  presetText: { textAlign: "center" },
  presetHeart: { position: "absolute", top: 4, right: 6 },
  anonRow: { flexDirection: "row", alignItems: "center", gap: 12, padding: 12, borderWidth: 1.5 },
  anonBubble: { width: 36, height: 36, borderRadius: 18, alignItems: "center", justifyContent: "center" },
  checkbox: { width: 24, height: 24, borderRadius: 7, borderWidth: 2, alignItems: "center", justifyContent: "center" },
  twoCol: { flexDirection: "row", gap: 10 },
  hintRow: { flexDirection: "row", alignItems: "flex-start", gap: 6 },
  chargedNote: { textAlign: "center", marginTop: 6 },
  errorBanner: { flexDirection: "row", alignItems: "center", gap: 8, padding: 10, marginBottom: 10 },
  cardPreview: { padding: 16, marginBottom: 16, overflow: "hidden", minHeight: 150, justifyContent: "space-between" },
  cardTop: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  chip: { width: 36, height: 26 },
  cardNumber: { marginVertical: 14 },
  cardBottom: { flexDirection: "row", alignItems: "flex-end", gap: 12 },
});
