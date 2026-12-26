import React, { useCallback, useEffect, useState } from "react";
import { View, Text, StyleSheet, Share } from "react-native";
import { useFocusEffect } from "@react-navigation/native";
import { Ionicons } from "@expo/vector-icons";
import { useTheme } from "../../context/ThemeContext";
import { donationApi } from "../../api/index";
import { useAuth } from "../../context/AuthContext";
import {
  Screen,
  ScreenHeader,
  Card,
  Button,
  Badge,
  Mascot,
  EmptyState,
  FullScreenLoader,
  PawIcon,
  SuccessBurst,
  FadeInView,
  FitText,
} from "../../ui";
import { formatRs, formatPkr, formatDateTime, methodLabel } from "../../utils/donationFormat";
import { useRegion } from "../../hooks/useRegion";
import { errorMessage, useMountedRef } from "../../utils/screenHelpers";

// Why there is no receipt, by donation status (failed / pending / refunded).
const NO_RECEIPT_NOTE = {
  failed: "This payment failed, so no money was taken and no receipt was issued.",
  pending: "This payment hasn't been confirmed yet, so there is no receipt. Check back here later.",
  refunded: "This payment was refunded, so there is no receipt.",
};

// Params: { receipt? (from POST /donations), donationId?, justPaid?,
//           notified? (true only if the confirmation notification was posted) }
export default function DonationReceiptScreen({ navigation, route }) {
  const { theme, type, radius, space } = useTheme();
  const { user, role } = useAuth();
  const isAdmin = role === "admin"; // test-mode notes are for admins only
  // Amounts are stored in PKR; outside PKR the receipt also shows what was charged.
  const converted = useRegion().currency !== "PKR";
  const { donationId, justPaid, notified } = route.params || {};
  const [receipt, setReceipt] = useState(route.params?.receipt || null);
  const [donation, setDonation] = useState(null);
  const [loading, setLoading] = useState(!route.params?.receipt);
  const [error, setError] = useState(null);
  const [burst, setBurst] = useState(0);
  const mounted = useMountedRef();
  const hasParamReceipt = !!route.params?.receipt;

  const load = useCallback(async () => {
    if (hasParamReceipt) return;
    if (!donationId) {
      // Nothing to fetch - don't leave the spinner up forever.
      setError("Donation not found.");
      setLoading(false);
      return;
    }
    setError(null);
    try {
      const res = await donationApi.getReceipt(donationId);
      if (!mounted.current) return;
      setReceipt(res.data.receipt || null);
      setDonation(res.data.donation || null);
    } catch (e) {
      if (mounted.current) setError(e.status === 404 ? "Donation not found." : errorMessage(e, "Could not load this receipt."));
    } finally {
      if (mounted.current) setLoading(false);
    }
  }, [donationId, hasParamReceipt, mounted]);

  const retry = () => { setLoading(true); load(); };

  useFocusEffect(useCallback(() => { load(); }, [load]));

  // Celebrate once, shortly after a fresh payment lands on this screen.
  useEffect(() => {
    if (!justPaid || !receipt) return undefined;
    const t = setTimeout(() => setBurst((n) => (n === 0 ? 1 : n)), 350);
    return () => clearTimeout(t);
  }, [justPaid, receipt]);

  const share = () => {
    if (!receipt) return;
    Share.share({
      message:
        `Donation receipt ${receipt.receipt_number}\n` +
        `Amount: ${formatRs(receipt.amount)}\n` +
        (converted ? `Charged as ${formatPkr(receipt.amount)}\n` : "") +
        `For: ${receipt.campaign_title || "General fund"}\n` +
        `Date: ${formatDateTime(receipt.paid_at)}\n` +
        `Paid with: ${receipt.method_label}\n` +
        `Transaction: ${receipt.transaction_id}` +
        (receipt.test_mode && isAdmin ? "\n(TEST MODE: no real money charged)" : ""),
    }).catch(() => {});
  };

  if (loading) {
    return <FullScreenLoader message="Fetching your receipt…" />;
  }

  // Failed / pending donation opened from history.
  if (!receipt) {
    return (
      <Screen>
        <ScreenHeader title="Donation" />
        {error ? (
          <EmptyState
            mascot="oops"
            tone="rose"
            title="Oops! Ruff moment."
            message={error}
            action={donationId ? { label: "Try again", icon: "refresh", variant: "secondary", onPress: retry } : undefined}
          />
        ) : donation ? (
          <Card index={0}>
            <View style={styles.failHead}>
              <View style={[styles.failBubble, { backgroundColor: theme.status[donation.status]?.bg || theme.surfaceAlt }]}>
                <Ionicons
                  name={donation.status === "failed" ? "close" : "time-outline"}
                  size={22}
                  color={theme.status[donation.status]?.fg || theme.textSecondary}
                />
              </View>
              <View style={styles.flex}>
                <Badge status={donation.status} />
                <FitText style={[type.h2, { color: theme.text, marginTop: space.xs }]} minScale={0.6}>{formatRs(donation.amount)}</FitText>
                {converted ? (
                  <Text style={[type.caption, { color: theme.textSecondary }]}>{formatPkr(donation.amount)}</Text>
                ) : null}
              </View>
            </View>
            <DashedLine color={theme.border} style={styles.divider} />
            <Row k="For" v={donation.campaign?.title || donation.purpose || "General fund"} />
            <Row k="Method" v={methodLabel(donation.payment_method, donation.card_last4)} />
            <Row k="Attempted" v={formatDateTime(donation.created_at)} />
            {donation.failure_reason ? <Row k="Reason" v={donation.failure_reason} /> : null}
            <View style={[styles.noteBox, { backgroundColor: theme.infoSoft, borderRadius: radius.sm }]}>
              <Ionicons name="information-circle" size={16} color={theme.info} />
              <Text style={[type.caption, styles.flex, { color: theme.text }]}>
                {NO_RECEIPT_NOTE[donation.status] || "There is no receipt for this payment."}
              </Text>
            </View>
            {/* The donor's own failed payment: one tap back to the same form. */}
            {donation.status === "failed" && !!user?.id && donation.donor_id === user.id ? (
              <Button
                title="Try again"
                icon="refresh"
                size="sm"
                onPress={() => navigation.navigate("Donate", {
                  campaign: donation.campaign?.id ? { id: donation.campaign.id, title: donation.campaign.title } : null,
                })}
                style={{ marginTop: space.md, alignSelf: "flex-start" }}
              />
            ) : null}
          </Card>
        ) : (
          <EmptyState
            mascot="oops"
            tone="rose"
            title="Oops! Ruff moment."
            message="This receipt isn't available."
            action={donationId ? { label: "Try again", icon: "refresh", variant: "secondary", onPress: retry } : undefined}
          />
        )}
      </Screen>
    );
  }

  return (
    <Screen pattern={!!justPaid}>
      {justPaid ? (
        <View style={styles.hero}>
          <View style={styles.burstWrap}>
            <View style={[styles.mascotBlob, { backgroundColor: theme.pastel.rose.bg }]}>
              <Mascot name="heart" size={104} animated />
            </View>
            <SuccessBurst play={burst} size={220} />
          </View>
          <FadeInView delay={60}>
            <Text style={[type.display, styles.center, { color: theme.text }]}>Thank you!{' '}</Text>
          </FadeInView>
          <FadeInView delay={100}>
            <Text style={[type.body, styles.center, { color: theme.textSecondary, marginTop: space.xs }]}>
              {notified
                ? "Your donation was received. A confirmation notification has been sent to this device."
                : "Your donation was received. Your receipt is saved in My donations."}
            </Text>
          </FadeInView>
        </View>
      ) : (
        <ScreenHeader title="Donation receipt" />
      )}

      <FadeInView delay={justPaid ? 130 : 40}>
        <View style={[styles.ticket, { backgroundColor: theme.card, borderColor: theme.border, borderRadius: radius.lg }]}>
          <View style={styles.watermark} pointerEvents="none">
            <PawIcon size={120} color={theme.pattern} />
          </View>
          <View style={styles.ticketHead}>
            <Text style={[type.overline, styles.flex, { color: theme.textSecondary }]}>Receipt</Text>
            <Badge status="completed" label="PAID" icon="checkmark" />
          </View>
          <Text style={[type.h3, { color: theme.text, marginTop: space.sm }]} selectable>{receipt.receipt_number}</Text>
          <FitText style={[type.display, { color: theme.primary, marginTop: space.xs }]} minScale={0.5}>{formatRs(receipt.amount)}</FitText>
          {converted ? (
            <Text style={[type.small, { color: theme.textSecondary }]} selectable>Charged as {formatPkr(receipt.amount)}</Text>
          ) : null}

          {/* Perforated edge */}
          <View style={styles.perforation}>
            <View style={[styles.notch, styles.notchLeft, { backgroundColor: theme.background }]} />
            <DashedLine color={theme.borderStrong} style={styles.dash} />
            <View style={[styles.notch, styles.notchRight, { backgroundColor: theme.background }]} />
          </View>

          <Row k="For" v={receipt.campaign_title || "General fund"} />
          <Row k="Date" v={formatDateTime(receipt.paid_at)} />
          <Row k="Paid with" v={receipt.method_label} />
          <Row k="Transaction ID" v={receipt.transaction_id} selectable />
          {receipt.donor_name ? <Row k="Donor" v={receipt.donor_name + (receipt.is_anonymous ? " (shown publicly as Anonymous)" : "")} /> : null}
          {receipt.message ? <Row k="Message" v={`“${receipt.message}”`} /> : null}
          {!!receipt.test_mode && isAdmin && (
            <View style={[styles.testNote, { backgroundColor: theme.warningSoft, borderRadius: radius.sm }]}>
              <Text style={[type.caption, styles.flex, { color: theme.pastel.butter.fg }]}>🧪 TEST MODE: simulated payment, no real money was charged.</Text>
            </View>
          )}
        </View>
      </FadeInView>

      <FadeInView delay={justPaid ? 160 : 80} style={styles.actions}>
        <Button title="Share receipt" icon="share-outline" variant="secondary" onPress={share} fullWidth />
        {justPaid ? (
          <>
            <Button title="View my donations" icon="receipt-outline" variant="secondary" onPress={() => navigation.replace("MyDonations")} fullWidth />
            <Button title="Done" icon="checkmark-circle" onPress={() => navigation.goBack()} fullWidth />
          </>
        ) : null}
      </FadeInView>
    </Screen>
  );
}

// iOS doesn't draw a dashed border on one side only, so this shows just the top
// edge of a fully bordered box.
function DashedLine({ color, style }) {
  return (
    <View style={[styles.dashClip, style]}>
      <View style={[styles.dashBox, { borderColor: color }]} />
    </View>
  );
}

function Row({ k, v, selectable }) {
  const { theme, type } = useTheme();
  return (
    <View style={styles.row}>
      <Text style={[type.small, { color: theme.textSecondary }]}>{k}{' '}</Text>
      <Text style={[type.smallStrong, styles.rowVal, { color: theme.text }]} selectable={selectable}>{v || "-"}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  center: { textAlign: "center" },
  hero: { alignItems: "center", marginBottom: 20, marginTop: 8 },
  burstWrap: { alignItems: "center", justifyContent: "center", marginBottom: 12, minHeight: 150, minWidth: 220 },
  mascotBlob: { width: 140, height: 140, borderRadius: 70, alignItems: "center", justifyContent: "center" },
  ticket: { padding: 20, borderWidth: 1, overflow: "visible" },
  watermark: { position: "absolute", right: 10, top: 10, opacity: 0.07, transform: [{ rotate: "18deg" }] },
  ticketHead: { flexDirection: "row", alignItems: "center", gap: 12 },
  perforation: { flexDirection: "row", alignItems: "center", marginVertical: 16, marginHorizontal: -20 },
  notch: { width: 22, height: 22, borderRadius: 11 },
  notchLeft: { marginLeft: -11 },
  notchRight: { marginRight: -11 },
  dash: { flex: 1, marginHorizontal: 6 },
  row: { flexDirection: "row", justifyContent: "space-between", paddingVertical: 6, gap: 12 },
  rowVal: { flexShrink: 1, textAlign: "right" },
  testNote: { flexDirection: "row", alignItems: "center", gap: 6, marginTop: 12, padding: 10 },
  failHead: { flexDirection: "row", alignItems: "center", gap: 14 },
  failBubble: { width: 48, height: 48, borderRadius: 24, alignItems: "center", justifyContent: "center" },
  divider: { marginVertical: 14 },
  dashClip: { height: 1.5, overflow: "hidden" },
  dashBox: { height: 12, borderWidth: 1.5, borderStyle: "dashed", marginHorizontal: -2 },
  noteBox: { flexDirection: "row", alignItems: "flex-start", gap: 6, marginTop: 12, padding: 10 },
  actions: { gap: 10, marginTop: 16 },
});
