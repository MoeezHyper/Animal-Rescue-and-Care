import React from "react";
import { View, Text, StyleSheet } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useTheme } from "../../context/ThemeContext";
import { useAuth } from "../../context/AuthContext";
import { donationApi } from "../../api/index";
import {
  Screen,
  BackButton,
  Card,
  Button,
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
} from "../../ui";
import ProgressBar from "./ProgressBar";
import { CoverArt, CategoryPill } from "./donationUi";
import { formatRs, formatRsShort, formatPkr, formatDate } from "../../utils/donationFormat";
import { useRegion } from "../../hooks/useRegion";
import { errorMessage } from "../../utils/screenHelpers";
import { useCachedQuery } from "../../hooks/useCachedQuery";
import { qk, TTL } from "../../utils/queryKeys";
const EMPTY_LIST = [];

// Params: { campaignId, campaign? (for instant render) }
export default function CampaignDetailScreen({ navigation, route }) {
  const { theme, type, radius, space } = useTheme();
  const { role } = useAuth();
  const { campaignId } = route.params || {};
  // Goals are set in PKR; outside PKR the exact goal is shown small under the converted one.
  const converted = useRegion().currency !== "PKR";

  // Cached per campaign (the list's copy renders instantly until it arrives).
  const { data, error: loadError, loading, refreshing, refresh } = useCachedQuery(
    campaignId ? qk.campaign(campaignId) : null,
    () => donationApi.getCampaign(campaignId).then((res) => ({
      campaign: res.data.campaign,
      donors: res.data.recent_donors || [],
    })),
    { ttl: TTL.campaigns },
  );
  const campaign = data?.campaign || route.params?.campaign || null;
  const donors = data?.donors || EMPTY_LIST;
  const error = !campaignId
    ? "This campaign no longer exists."
    : loadError
      ? (loadError.status === 404 ? "This campaign no longer exists." : errorMessage(loadError, "Could not load this campaign."))
      : null;
  const onRefresh = refresh;
  const retry = refresh;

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

  return (
    <Screen refreshing={refreshing} onRefresh={onRefresh}>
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
        <Text style={[type.h1, { color: theme.text }]} accessibilityRole="header">{campaign.title}</Text>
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
        <Text style={[type.number, { color: theme.primary }]} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.6}>{formatRs(campaign.raised)}</Text>
        <Text style={[type.small, { color: theme.textSecondary, marginBottom: converted ? 0 : space.md }]}>raised of {formatRs(campaign.goal_amount)} goal</Text>
        {converted ? (
          <Text style={[type.caption, { color: theme.textMuted, marginBottom: space.md }]}>Goal {formatPkr(campaign.goal_amount)}</Text>
        ) : null}
        <ProgressBar percent={campaign.percent} height={12} showPaw />
        <View style={[styles.statsRow, { borderTopColor: theme.border }]}>
          <Stat label="of goal" value={`${campaign.percent ?? 0}%`} icon="flag-outline" tone="mint" />
          <Stat label="donors" value={campaign.donor_count ?? 0} icon="people-outline" tone="peach" />
          <Stat label="still needed" value={formatRsShort(campaign.remaining)} icon="hourglass-outline" tone="butter" />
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
          <Button
            title="Give to the general fund"
            icon="heart-outline"
            size="sm"
            variant="secondary"
            onPress={() => navigation.navigate("Donate", { campaign: null })}
            style={{ marginTop: space.md, alignSelf: "flex-start" }}
          />
        </Card>
      )}

      {/* NGO staff who did not start this campaign: say why there is no Edit button. */}
      {role === "ngo" && !campaign.can_manage ? (
        <View style={[styles.inlineRow, { marginTop: space.md }]}>
          <Ionicons name="lock-closed-outline" size={14} color={theme.textMuted} />
          <Text style={[type.caption, styles.flex, { color: theme.textMuted }]}>
            Only the team that started this campaign can edit it.
          </Text>
        </View>
      ) : null}

      {/* Staff tools */}
      {campaign.can_manage && (
        <Section>
          <SectionTitle title="Manage" icon="construct-outline" style={styles.sectionTitle} />
          <Button title="Edit campaign" icon="create-outline" variant="secondary" size="sm" fullWidth onPress={() => navigation.navigate("CampaignForm", { campaign })} />
        </Section>
      )}

      {/* Donor wall */}
      <Section>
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
                      <Text style={[type.bodyStrong, { color: theme.primary }]} numberOfLines={1}>{formatRs(d.amount)}{' '}</Text>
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
      <Text style={[type.bodyStrong, { color: theme.text }]} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.6}>{value}{' '}</Text>
      <Text style={[type.caption, { color: theme.textSecondary }]}>{label}{' '}</Text>
    </View>
  );
}

// One major block of the page. The gap above it is deliberately larger than the
// gaps between items inside it, so each section reads as its own unit.
function Section({ children }) {
  const { space } = useTheme();
  return <View style={{ marginTop: space.xxxl }}>{children}</View>;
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
  sectionTitle: { marginTop: 0, marginBottom: 12 },
  inlineEmpty: { flexDirection: "row", alignItems: "center", gap: 12 },
  mascotBlob: { width: 60, height: 60, borderRadius: 30, alignItems: "center", justifyContent: "center" },
  donorRow: { flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 10, paddingHorizontal: 12 },
  donorRight: { alignItems: "flex-end", gap: 2 },
  quote: { fontStyle: "italic", marginTop: 2 },
});
