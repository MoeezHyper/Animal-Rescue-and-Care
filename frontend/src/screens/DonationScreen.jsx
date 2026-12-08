import React, { useCallback, useEffect, useState } from "react";
import { View, Text, StyleSheet, Pressable } from "react-native";
import { useFocusEffect } from "@react-navigation/native";
import { Ionicons } from "@expo/vector-icons";
import { LinearGradient } from "expo-linear-gradient";
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";
import { useTheme } from "../context/ThemeContext";
import { useAuth } from "../context/AuthContext";
import { donationApi } from "../api/index";
import {
  Screen,
  ScreenHeader,
  Card,
  Button,
  Badge,
  SectionTitle,
  EmptyState,
  ErrorState,
  Skeleton,
  PawIcon,
  PawPattern,
  FadeInView,
  AnimatedPressable,
  usePressScale,
} from "../ui";
import ProgressBar from "./donations/ProgressBar";
import { CoverArt, CategoryPill, CampaignSkeleton } from "./donations/donationUi";
import { formatRs } from "../utils/donationFormat";
import { errorMessage, useMountedRef } from "../utils/screenHelpers";

// Module 12 — campaign list (entry point of the Donate tab / Donate tile).
export default function DonationScreen({ navigation }) {
  const { theme, type, radius, space } = useTheme();
  const { role } = useAuth();
  const isStaff = role === "ngo" || role === "admin";
  const [campaigns, setCampaigns] = useState([]);
  const [generalFund, setGeneralFund] = useState(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState(null);
  const [showPast, setShowPast] = useState(false);
  const mounted = useMountedRef();

  const load = useCallback(async () => {
    setError(null);
    try {
      const res = await donationApi.getCampaigns({ status: "all" });
      if (!mounted.current) return;
      setCampaigns(res.data.campaigns || []);
      setGeneralFund(res.data.general_fund || null);
    } catch (e) {
      if (mounted.current) setError(errorMessage(e, "Could not load campaigns."));
    } finally {
      if (mounted.current) setLoading(false);
    }
  }, [mounted]);

  useFocusEffect(useCallback(() => { load(); }, [load]));

  const onRefresh = async () => {
    setRefreshing(true);
    await load();
    if (mounted.current) setRefreshing(false);
  };

  const open = campaigns.filter((c) => c.accepting_donations);
  const past = campaigns.filter((c) => !c.accepting_donations);

  const renderCampaign = (c, i) => {
    const ended = c.is_expired && c.status === "active";
    const daysLeft = c.days_left != null && c.accepting_donations
      ? (c.days_left === 0 ? "last day" : `${c.days_left} days left`)
      : null;
    return (
      <Card
        key={c.id}
        index={i}
        padding={0}
        onPress={() => navigation.navigate("CampaignDetail", { campaignId: c.id, campaign: c })}
        accessibilityLabel={`Open campaign ${c.title}`}
      >
        <CoverArt
          uri={c.image_url}
          category={c.category}
          height={c.image_url ? 150 : 92}
          radiusStyle={{ borderTopLeftRadius: radius.lg - 1, borderTopRightRadius: radius.lg - 1 }}
          paws={false}
        >
          <CategoryPill category={c.category} onImage={!!c.image_url} />
          <View style={styles.flex} />
          {!c.accepting_donations && (
            <Badge status={ended ? "closed" : c.status} label={ended ? "ENDED" : undefined} />
          )}
        </CoverArt>
        <View style={{ padding: space.lg, paddingTop: space.md }}>
          <Text style={[type.title, { color: theme.text }]} numberOfLines={2}>{c.title}</Text>
          <View style={styles.metaRow}>
            <Ionicons name="people-outline" size={14} color={theme.textSecondary} />
            <Text style={[type.small, { color: theme.textSecondary }]}>
              {c.donor_count || 0} donor{c.donor_count === 1 ? "" : "s"}
            </Text>
            {daysLeft ? (
              <>
                <Ionicons name="time-outline" size={14} color={c.days_left <= 3 ? theme.pastel.rose.fg : theme.textSecondary} style={styles.metaGap} />
                <Text style={[type.small, styles.flex, { color: c.days_left <= 3 ? theme.pastel.rose.fg : theme.textSecondary }]} numberOfLines={1}>
                  {daysLeft}
                </Text>
              </>
            ) : null}
          </View>
          <ProgressBar
            percent={c.percent}
            label={`${formatRs(c.raised)} raised`}
            rightLabel={`${c.percent ?? 0}% of ${formatRs(c.goal_amount)}`}
            style={{ marginTop: space.md }}
          />
          {c.spent > 0 && (
            <View style={[styles.spentNote, { backgroundColor: theme.surfaceAlt, borderRadius: radius.sm }]}>
              <Ionicons name="receipt-outline" size={14} color={theme.pastel.sky.fg} />
              <Text style={[type.caption, styles.flex, { color: theme.textSecondary }]}>
                {formatRs(c.spent)} already used ({c.spent_percent ?? 0}% of raised)
              </Text>
            </View>
          )}
        </View>
      </Card>
    );
  };

  return (
    <Screen refreshing={refreshing} onRefresh={onRefresh}>
      <ScreenHeader
        title="Donate"
        emoji="💝"
        tone="peach"
        subtitle="Every rupee goes to rescue, treatment, food and shelter — and you can see how it is spent."
      />

      <FadeInView delay={40} style={styles.topActions}>
        <Button title="My donations" icon="receipt-outline" variant="secondary" size="sm" onPress={() => navigation.navigate("MyDonations")} style={styles.flex} />
        {isStaff && <Button title="Manage" icon="stats-chart-outline" variant="soft" size="sm" onPress={() => navigation.navigate("DonationManage")} style={styles.flex} />}
      </FadeInView>

      {loading ? (
        <View accessibilityLabel="Loading campaigns">
          <Skeleton height={132} radius={radius.xl} style={{ marginBottom: space.lg }} />
          <Skeleton width="45%" height={18} style={{ marginBottom: space.sm }} />
          <CampaignSkeleton />
          <CampaignSkeleton />
        </View>
      ) : error && campaigns.length === 0 && !generalFund ? (
        <ErrorState message={error} onRetry={() => { setLoading(true); load(); }} />
      ) : (
        <>
          {/* A failed refresh keeps the loaded campaigns on screen. */}
          {error ? <ErrorState compact message={error} onRetry={load} style={{ marginBottom: space.md }} /> : null}
          <GeneralFundHero generalFund={generalFund} onPress={() => navigation.navigate("Donate", { campaign: null })} />

          <SectionTitle
            title="Active campaigns"
            emoji="🎯"
            subtitle={open.length ? `${open.length} cause${open.length === 1 ? "" : "s"} need${open.length === 1 ? "s" : ""} your help` : undefined}
          />
          {open.length === 0 ? (
            <Card>
              <EmptyState
                compact
                mascot="heart"
                tone="peach"
                title="No active campaigns right now"
                message="The general fund is always open — every gift still reaches a wagging tail."
              />
            </Card>
          ) : (
            open.map(renderCampaign)
          )}

          {past.length > 0 && (
            <>
              <CollapseToggle
                open={showPast}
                onPress={() => setShowPast((v) => !v)}
                label={`Completed & closed (${past.length})`}
              />
              {showPast && past.map(renderCampaign)}
            </>
          )}
        </>
      )}
    </Screen>
  );
}

// Big gradient tile for the always-open general fund.
function GeneralFundHero({ generalFund, onPress }) {
  const { theme, type, radius, shadow } = useTheme();
  const { animatedStyle, handlers } = usePressScale(0.97);
  return (
    <FadeInView delay={80}>
      <AnimatedPressable
        onPress={onPress}
        {...handlers}
        accessibilityRole="button"
        accessibilityLabel="Donate to the general fund"
        style={[{ borderRadius: radius.xl }, shadow.glow(theme.primary), animatedStyle]}
      >
        <View style={[styles.hero, { borderRadius: radius.xl }]}>
          <LinearGradient
            colors={[theme.primary, theme.primaryDark]}
            start={{ x: 0, y: 0 }}
            end={{ x: 1, y: 1 }}
            style={StyleSheet.absoluteFill}
          />
          <PawPattern color={theme.onPrimary} opacity={0.1} />
          <View style={styles.heroRow}>
            <View style={[styles.heroBubble, { backgroundColor: theme.surface }]}>
              <PawIcon size={32} color={theme.primary} heart heartColor={theme.surface} />
            </View>
            <View style={styles.flex}>
              <Text style={[type.caption, { color: theme.onPrimary, opacity: 0.85 }]}>Always open</Text>
              <Text style={[type.h3, { color: theme.onPrimary }]}>General fund</Text>
              <Text style={[type.small, { color: theme.onPrimary }]}>Used wherever the need is greatest.</Text>
            </View>
          </View>
          <View style={styles.heroFooter}>
            {generalFund ? (
              <View style={[styles.flex, styles.heroStat]}>
                <Ionicons name="heart" size={14} color={theme.onPrimary} />
                <Text style={[type.smallStrong, styles.flex, { color: theme.onPrimary }]} numberOfLines={2}>
                  {formatRs(generalFund.raised)} from {generalFund.donor_count || 0} donor{generalFund.donor_count === 1 ? "" : "s"}
                </Text>
              </View>
            ) : (
              <View style={styles.flex} />
            )}
            <View style={[styles.heroCta, { backgroundColor: theme.surface }]}>
              <Text style={[type.button, { color: theme.primary }]}>Donate</Text>
              <Ionicons name="arrow-forward" size={16} color={theme.primary} />
            </View>
          </View>
        </View>
      </AnimatedPressable>
    </FadeInView>
  );
}

// Section header that expands/collapses the past campaigns (chevron rotates).
function CollapseToggle({ open, onPress, label }) {
  const { theme, type, motion } = useTheme();
  const rot = useSharedValue(open ? 1 : 0);
  useEffect(() => {
    rot.value = withTiming(open ? 1 : 0, { duration: motion.duration.base });
  }, [open, rot, motion.duration.base]);
  const chevron = useAnimatedStyle(() => ({ transform: [{ rotate: `${rot.value * 180}deg` }] }));
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ expanded: open }}
      style={({ pressed }) => [styles.toggle, { opacity: pressed ? 0.7 : 1 }]}
    >
      <Ionicons name="archive-outline" size={18} color={theme.textSecondary} />
      <Text style={[type.h3, styles.flex, { color: theme.text }]}>{label}</Text>
      <Animated.View style={[styles.chevron, { backgroundColor: theme.surfaceAlt }, chevron]}>
        <Ionicons name="chevron-down" size={16} color={theme.textSecondary} />
      </Animated.View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  topActions: { flexDirection: "row", gap: 10, marginBottom: 16 },
  hero: { padding: 18, overflow: "hidden" },
  heroRow: { flexDirection: "row", alignItems: "center", gap: 14 },
  heroBubble: { width: 58, height: 58, borderRadius: 29, alignItems: "center", justifyContent: "center" },
  heroFooter: { flexDirection: "row", alignItems: "center", gap: 12, marginTop: 16 },
  heroStat: { flexDirection: "row", alignItems: "center", gap: 6 },
  heroCta: { flexDirection: "row", alignItems: "center", gap: 6, paddingVertical: 8, paddingHorizontal: 16, borderRadius: 999 },
  metaRow: { flexDirection: "row", alignItems: "center", gap: 4, marginTop: 4 },
  metaGap: { marginLeft: 8 },
  spentNote: { flexDirection: "row", alignItems: "center", gap: 6, marginTop: 10, paddingVertical: 6, paddingHorizontal: 8 },
  toggle: { flexDirection: "row", alignItems: "center", gap: 8, marginTop: 24, marginBottom: 10 },
  chevron: { width: 28, height: 28, borderRadius: 14, alignItems: "center", justifyContent: "center" },
});
