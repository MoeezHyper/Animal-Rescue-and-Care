// In-app Notifications inbox (Home stack, every role).
//
// Shows everything relevant to the signed-in account in one place: the
// events that are also phone notifications (vaccine / appointment reminders,
// donation receipts - marked with a small phone icon) and the ones that only
// live here (report updates, appointment and adoption decisions, new
// applications, campaign updates, NGO / vet / admin activity, scans waiting
// to upload on this phone). There is no server push, so the feed is
// refreshed on focus, every minute while this screen is open, and on pull.
import React, { memo, useCallback, useEffect, useMemo, useState } from "react";
import { Linking, Platform, StyleSheet, Text, View } from "react-native";
import { RefreshSectionList } from "../ui/PawRefresh";
import { Ionicons } from "@expo/vector-icons";
import Animated from "react-native-reanimated";
import { useTheme } from "../context/ThemeContext";
import { useAuth } from "../context/AuthContext";
import { useNotificationInbox } from "../hooks/useNotificationInbox";
import { useNotificationsBlocked } from "../hooks/useNotificationsBlocked";
import { useStaleErrorToast } from "../hooks/useStaleErrorToast";
import { errorMessage } from "../utils/screenHelpers";
import {
  filterInbox,
  formatRelativeTime,
  groupByDay,
  routeForInboxTarget,
} from "../utils/notificationInbox";
import {
  Button,
  Card,
  Chip,
  EmptyState,
  ErrorState,
  Screen,
  ScreenHeader,
  SkeletonList,
  fadeIn,
  exitFade,
  useScreenPadding,
} from "../ui";

// "Unread. Title. Body. 5 minutes ago." - parts that already end a sentence
// (most bodies end in ".") don't get a second full stop.
const spokenSentences = (parts) =>
  parts
    .map((p) => (typeof p === "string" ? p.trim() : ""))
    .filter(Boolean)
    .map((p) => (/[.!?…]$/.test(p) ? p : `${p}.`))
    .join(" ");

const iconFor = (name) => (name && Ionicons.glyphMap && Ionicons.glyphMap[name] != null ? name : "notifications-outline");

// One inbox row; memoised so polling / pull-to-refresh don't re-render every card.
const InboxRow = memo(function InboxRow({ item, index, now, reachable, onOpen }) {
  const { theme, type } = useTheme();
  const p = theme.pastel[item.tone] || theme.pastel.mint;
  const when = formatRelativeTime(item.atMs, now);
  const spokenWhen = formatRelativeTime(item.atMs, now, { long: true });
  const label = spokenSentences([
    item.unread ? "Unread" : null,
    item.title,
    item.body,
    spokenWhen,
    item.pushed ? "Also sent to your phone" : null,
  ]);
  return (
    <Card
      index={index}
      onPress={() => onOpen(item)}
      accessibilityLabel={label}
      accessibilityHint={reachable ? "Opens the details" : "Marks it as read"}
      style={styles.row}
    >
      <View style={[styles.bubble, { backgroundColor: p.bg }]}>
        <Ionicons name={iconFor(item.icon)} size={18} color={p.fg} />
      </View>
      <View style={styles.flex}>
        <View style={styles.titleRow}>
          <Text style={[item.unread ? type.title : type.bodyStrong, styles.flex, { color: theme.text }]} numberOfLines={2}>
            {item.title}
          </Text>
          {item.unread ? <View style={[styles.dot, { backgroundColor: theme.primary }]} /> : null}
        </View>
        {item.body ? (
          <Text style={[type.small, styles.body, { color: theme.textSecondary }]} numberOfLines={2}>
            {item.body}
          </Text>
        ) : null}
        <View style={styles.metaRow}>
          <Text style={[type.caption, { color: theme.textMuted }]}>{when}{' '}</Text>
          {item.pushed ? <Ionicons name="phone-portrait-outline" size={12} color={theme.textMuted} /> : null}
        </View>
      </View>
      {reachable ? <Ionicons name="chevron-forward" size={18} color={theme.textMuted} style={styles.chevron} /> : null}
    </Card>
  );
});

const keyExtractor = (item) => item.id;

export default function NotificationsScreen({ navigation }) {
  const { theme, type, space } = useTheme();
  const { role } = useAuth();
  const pad = useScreenPadding();
  // null until the first data arrives: then open on Unread when there is
  // something unread, otherwise on All (so the page never opens empty).
  const [chosenFilter, setFilter] = useState(null);
  const {
    items,
    unreadCount,
    loading,
    hasData,
    error,
    warnings,
    refreshing,
    refresh,
    markRead,
    markAllRead,
    updatedAt,
  } = useNotificationInbox({ poll: true });
  useStaleErrorToast(error, hasData);
  useEffect(() => {
    if (chosenFilter === null && hasData) setFilter(unreadCount > 0 ? "unread" : "all");
  }, [chosenFilter, hasData, unreadCount]);
  const filter = chosenFilter ?? (unreadCount > 0 ? "unread" : "all");
  // Only owners get phone reminders today; tell them the inbox still works.
  const phoneBlocked = useNotificationsBlocked({ enabled: role === "user" });

  // Relative times ("5m") are recomputed whenever the feed changes (at least
  // every minute while polling).
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const now = useMemo(() => Date.now(), [items, updatedAt]);
  const visible = useMemo(() => filterInbox(items, filter), [items, filter]);
  const sections = useMemo(() => groupByDay(visible, now), [visible, now]);
  // Position in the whole list (entrance stagger for the first screenful only).
  const indexById = useMemo(() => new Map(visible.map((it, i) => [it.id, i])), [visible]);

  const open = useCallback(
    (item) => {
      markRead([item.id]);
      const route = routeForInboxTarget(item.target, role);
      const leaf = route?.params?.params;
      if (leaf) navigation.navigate(leaf.screen, leaf.params);
    },
    [markRead, navigation, role],
  );

  const renderItem = useCallback(
    ({ item }) => (
      <InboxRow
        item={item}
        index={indexById.get(item.id) ?? 99}
        now={now}
        reachable={!!routeForInboxTarget(item.target, role)}
        onOpen={open}
      />
    ),
    [indexById, now, role, open],
  );

  const renderSectionHeader = useCallback(
    ({ section }) => (
      <Text style={[type.overline, styles.sectionHeader, { color: theme.textMuted }]} accessibilityRole="header">
        {section.title}
      </Text>
    ),
    [type.overline, theme.textMuted],
  );

  const loadError = error ? errorMessage(error, "Could not load your notifications.") : null;
  const showSkeleton = loading && items.length === 0;

  const header = (
    <View>
      <ScreenHeader
        title="Notifications"
        emoji="🔔"
        tone="butter"
        right={
          <Button
            title="Mark all read"
            variant="ghost"
            size="sm"
            disabled={unreadCount === 0}
            onPress={markAllRead}
            accessibilityLabel="Mark all as read"
          />
        }
      />
      {role === "user" && phoneBlocked ? (
        <Animated.View entering={fadeIn()} exiting={exitFade()}>
          <Card tint="butter" elevated={false} padding={12} style={styles.note}>
            <View style={styles.noteRow}>
              <Ionicons name="notifications-off-outline" size={18} color={theme.pastel.butter.fg} />
              <Text style={[type.small, styles.flex, { color: theme.text }]}>
                Phone notifications are off. You'll still see everything here.
              </Text>
              <Button
                title="Open Settings"
                icon="settings-outline"
                size="sm"
                variant="secondary"
                onPress={() => Linking.openSettings().catch(() => {})}
                accessibilityLabel="Open Settings to turn on notifications"
              />
            </View>
          </Card>
        </Animated.View>
      ) : null}
      {!showSkeleton && (items.length > 0 || filter === "unread") ? (
        <View style={styles.chips}>
          <Chip label="All" selected={filter === "all"} onPress={() => setFilter("all")} size="sm" accessibilityLabel="Show: All" />
          <Chip
            label={`Unread (${unreadCount})`}
            selected={filter === "unread"}
            onPress={() => setFilter("unread")}
            size="sm"
            accessibilityLabel={`Show: Unread, ${unreadCount}`}
          />
        </View>
      ) : null}
      {warnings.length > 0 ? (
        <View style={styles.warnRow}>
          <Ionicons name="information-circle-outline" size={14} color={theme.textMuted} />
          <Text style={[type.caption, styles.flex, { color: theme.textMuted }]}>
            Some updates couldn't load. Pull to refresh.{' '}
          </Text>
        </View>
      ) : null}
      {loadError && !hasData && items.length > 0 ? (
        <ErrorState compact message={loadError} onRetry={refresh} retrying={refreshing} />
      ) : null}
      {showSkeleton ? <SkeletonList count={5} style={{ marginTop: space.sm }} /> : null}
    </View>
  );

  // What this role will find here, in its own words.
  const emptyMessage =
    role === "vet"
      ? "New bookings and appointment changes will show up here."
      : role === "ngo"
        ? "New street reports, adoption applications and donations will show up here."
        : role === "admin"
          ? "New street reports, campaigns and donations will show up here."
          : "Updates about your pets, reports, adoptions and donations will show up here.";

  let empty = null;
  if (!showSkeleton) {
    if (loadError && !hasData) {
      empty = <ErrorState message={loadError} onRetry={refresh} retrying={refreshing} />;
    } else if (filter === "unread") {
      empty = (
        <EmptyState
          compact
          mascot="paw"
          tone="butter"
          title="No unread notifications"
          message="You've seen everything new."
          action={{ label: "Show all", onPress: () => setFilter("all") }}
        />
      );
    } else {
      empty = (
        <EmptyState
          mascot="dog"
          tone="butter"
          title="You're all caught up"
          message={emptyMessage}
        />
      );
    }
  }

  return (
    <Screen scroll={false} padded={false} edges={[]}>
      <RefreshSectionList
        style={styles.flex}
        contentContainerStyle={pad}
        sections={sections}
        keyExtractor={keyExtractor}
        renderItem={renderItem}
        renderSectionHeader={renderSectionHeader}
        stickySectionHeadersEnabled={false}
        ListHeaderComponent={header}
        ListEmptyComponent={empty}
        showsVerticalScrollIndicator={false}
        refreshing={refreshing}
        onRefresh={refresh}
        refreshOffset={pad.paddingTop}
        initialNumToRender={10}
        maxToRenderPerBatch={10}
        windowSize={11}
        removeClippedSubviews={Platform.OS === "android"}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  row: { flexDirection: "row", alignItems: "flex-start", gap: 12 },
  bubble: { width: 40, height: 40, borderRadius: 20, alignItems: "center", justifyContent: "center" },
  titleRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  dot: { width: 8, height: 8, borderRadius: 4 },
  body: { marginTop: 2 },
  metaRow: { flexDirection: "row", alignItems: "center", gap: 4, marginTop: 4 },
  chevron: { alignSelf: "center" },
  sectionHeader: { marginTop: 14, marginBottom: 4 },
  chips: { flexDirection: "row", gap: 8, marginBottom: 10 },
  warnRow: { flexDirection: "row", alignItems: "center", gap: 6, marginTop: 8 },
  note: { marginVertical: 6 },
  noteRow: { flexDirection: "row", alignItems: "center", gap: 10 },
});
