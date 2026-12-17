import React, { useState } from "react";
import { View, Text, StyleSheet, Alert, Switch, Platform } from "react-native";
import * as Application from "expo-application";
import Animated from "react-native-reanimated";
import { useTheme } from "../context/ThemeContext";
import { useAuth } from "../context/AuthContext";
import { getErrorMessage } from "../api/axiosClient";
import { PendingSyncBanner } from "../components/PendingSyncBanner";
import { useNotificationInbox } from "../hooks/useNotificationInbox";
import { useAppUpdate } from "../hooks/useAppUpdate";
import { useServerAddress } from "../hooks/useServerAddress";
import { checkForUpdate, openSheet } from "../services/appUpdate";
import { displayAddress } from "../services/serverAddress";
import ServerAddressSheet from "../components/ServerAddressSheet";
import {
  Screen,
  ScreenHeader,
  Card,
  Avatar,
  Badge,
  ListRow,
  Divider,
  SectionTitle,
  PawIcon,
  PawSpinner,
  FadeInView,
  fadeIn,
  useEntranceAllowed,
  useToast,
} from "../ui";

// Role → label, icon and pastel for the badge.
const ROLE_META = {
  user: { label: "Pet Owner", icon: "paw", tone: "mint", emoji: "🐾" },
  vet: { label: "Veterinarian", icon: "medkit", tone: "sky", emoji: "🩺" },
  ngo: { label: "NGO Worker", icon: "business", tone: "rose", emoji: "🏢" },
  admin: { label: "Admin", icon: "shield-checkmark", tone: "lavender", emoji: "🛡️" },
};

export default function ProfileScreen({ navigation }) {
  const { theme, type, radius, isDark, toggleTheme } = useTheme();
  const { user, role, logout } = useAuth();
  const [signingOut, setSigningOut] = useState(false);
  // Unread count for the Notifications row (no polling here).
  const { unreadCount: unread } = useNotificationInbox();
  // The avatar fades in with the identity card, on the screen's first load only.
  const entranceOk = useEntranceAllowed();
  const toast = useToast();
  // In-app updater (Android release builds) + the runtime backend address.
  const update = useAppUpdate();
  const server = useServerAddress();
  const [serverOpen, setServerOpen] = useState(false);

  const handleLogout = async () => {
    if (signingOut) return;
    setSigningOut(true);
    try {
      await logout();
      // On success this screen unmounts (navigator switches to Login).
    } catch (err) {
      Alert.alert("Sign Out Failed", getErrorMessage(err, "Could not sign out. Please try again."));
      setSigningOut(false);
    }
  };

  const fullName =
    user?.user_metadata?.full_name ||
    user?.user_metadata?.name ||
    user?.name ||
    "User";

  const versionName = update.installed?.versionName || Application.nativeApplicationVersion || "1.0.0";
  const versionCode = update.installed?.versionCode ?? Application.nativeBuildVersion;
  const versionText = `${versionName}${versionCode ? ` (${versionCode})` : ""}`;
  const updateStatus = (() => {
    if (!update.enabled) {
      if (__DEV__) return "Development build";
      return Platform.OS === "android" ? "Updates aren't available in this build" : null;
    }
    if (update.checking) return "Checking…";
    const m = update.manifest;
    switch (update.phase) {
      case "downloading": {
        const p = update.progress;
        return `Downloading update ${p ? Math.floor((p.written / (p.total || 1)) * 100) : 0}%`;
      }
      case "verifying":
        return "Checking the download…";
      case "ready":
      case "needsPermission":
        return "Update ready to install";
      case "installing":
        return "Installing…";
      case "available":
        return m ? `Update available: v${m.versionName}` : "Update available";
      case "upToDate":
        return "Up to date";
      default:
        return update.lastResult === "error" ? "Couldn't check. Tap to try again" : "Check for updates";
    }
  })();
  const onVersionPress = async () => {
    if (update.manifest && ["available", "downloading", "verifying", "ready", "needsPermission"].includes(update.phase)) {
      openSheet();
      return;
    }
    if (update.checking) return;
    const res = await checkForUpdate({ manual: true });
    if (res.status === "available") openSheet();
    else if (res.status === "upToDate") toast.success(`You're up to date (v${res.versionName || versionName}).`);
    else if (res.message) toast.error(res.message);
  };

  const rawRole = role;
  const meta = ROLE_META[rawRole] || ROLE_META.user;
  const displayRole = meta.label;
  const p = theme.pastel[meta.tone];

  return (
    <View style={styles.root}>
      <Screen pattern>
        <ScreenHeader title="Profile" subtitle="Your account & preferences" back={false} />

        {/* Identity card */}
        <FadeInView index={0}>
          <Card tint={meta.tone} style={styles.hero}>
            <View pointerEvents="none" style={[styles.decoA, { opacity: 0.18 }]}>
              <PawIcon size={70} color={p.fg} />
            </View>
            <View pointerEvents="none" style={[styles.decoB, { opacity: 0.12 }]}>
              <PawIcon size={30} color={p.fg} heart />
            </View>
            <Animated.View entering={entranceOk ? fadeIn(80) : undefined}>
              <Avatar name={fullName} size={84} tone={meta.tone} ring />
            </Animated.View>
            <Text style={[type.h2, styles.center, { color: theme.text, marginTop: 12 }]} numberOfLines={2}>
              {fullName}{' '}
            </Text>
            <Text style={[type.small, styles.center, { color: theme.textSecondary }]} numberOfLines={1}>
              {user?.email || "-"}{' '}
            </Text>
            <Badge label={displayRole} icon={meta.icon} tone={meta.tone} style={[styles.roleBadge, { backgroundColor: theme.surface }]} />
          </Card>
        </FadeInView>

        {/* Scans analysed on this phone that are still being saved */}
        <PendingSyncBanner />

        {/* Account details */}
        <SectionTitle title="Account" icon="person-circle-outline" />
        <FadeInView index={1}>
          <Card padding={4}>
            <ListRow icon="person-outline" tone="mint" title="Name" subtitle={fullName} />
            <Divider inset />
            <ListRow icon="mail-outline" tone="sky" title="Email" subtitle={user?.email || "-"} />
            <Divider inset />
            <ListRow emoji={meta.emoji} tone={meta.tone} title="Role" subtitle={displayRole} />
          </Card>
        </FadeInView>

        {/* Preferences */}
        <SectionTitle title="Preferences" icon="options-outline" />
        <FadeInView index={2}>
          <Card padding={4}>
            <ListRow
              icon="notifications-outline"
              tone="butter"
              title="Notifications"
              subtitle={unread ? `${unread} unread` : "You're all caught up"}
              chevron
              accessibilityLabel={unread ? `Notifications, ${unread} unread` : "Notifications, you're all caught up"}
              onPress={() => navigation.navigate("HomeTab", { screen: "Notifications", initial: false })}
            />
            <Divider inset />
            <ListRow
              icon={isDark ? "moon" : "sunny-outline"}
              tone={isDark ? "lavender" : "butter"}
              title="Dark mode"
              subtitle={isDark ? "Easy on the eyes at night" : "Bright and cheerful"}
              right={
                <Switch
                  value={isDark}
                  onValueChange={toggleTheme}
                  accessibilityLabel="Dark mode"
                  trackColor={{ false: theme.borderStrong, true: theme.primary }}
                  thumbColor={isDark ? theme.text : theme.surface}
                  ios_backgroundColor={theme.borderStrong}
                />
              }
            />
            <Divider inset />
            <ListRow
              icon="server-outline"
              tone="sky"
              title="Server address"
              subtitle={`${displayAddress(server.url)} · ${server.isDefault ? "Default" : "Custom"}`}
              chevron
              accessibilityLabel={`Server address, ${displayAddress(server.url)}, ${server.isDefault ? "default" : "custom"}. Change`}
              onPress={() => setServerOpen(true)}
            />
            <Divider inset />
            <ListRow
              icon="cloud-download-outline"
              tone="mint"
              title="App version"
              subtitle={updateStatus ? `${versionText} · ${updateStatus}` : versionText}
              chevron={update.enabled}
              accessibilityLabel={`App version ${versionText}${updateStatus ? `. ${updateStatus}` : ""}`}
              onPress={update.enabled ? onVersionPress : undefined}
            />
          </Card>
        </FadeInView>

        {/* Developer tools (debug builds and the iOS emulator test build, see MainNavigator) */}
        {(__DEV__ || process.env.EXPO_PUBLIC_SELFTEST === "1") && (
          <>
            <SectionTitle title="Developer" icon="construct-outline" />
            <FadeInView index={3}>
              <Card padding={4}>
                <ListRow
                  icon="flask-outline"
                  tone="lavender"
                  title="On-device AI self-test"
                  subtitle="Run every model on the bundled samples"
                  onPress={() => navigation?.navigate("HomeTab", { screen: "OnDeviceSelfTest" })}
                />
              </Card>
            </FadeInView>
          </>
        )}

        {/* Sign out */}
        <FadeInView index={4}>
          <Card padding={4} style={styles.signOut}>
            <ListRow
              icon="log-out-outline"
              title={signingOut ? "Signing out…" : "Sign Out"}
              danger
              disabled={signingOut}
              chevron={false}
              onPress={handleLogout}
              right={signingOut ? <PawSpinner size={16} color={theme.error} /> : null}
            />
          </Card>
        </FadeInView>

        <View style={styles.footer}>
          <View style={[styles.footerPaw, { backgroundColor: theme.primaryLight, borderRadius: radius.pill }]}>
            <PawIcon size={18} color={theme.primary} heart />
          </View>
          <Text style={[type.caption, styles.center, { color: theme.textMuted }]}>
            Integrated Animal Welfare and Rescue System{' '}
          </Text>
          <Text style={[type.caption, styles.center, { color: theme.textMuted }]}>Made with 💚 for every paw{' '}</Text>
        </View>
      </Screen>
      <ServerAddressSheet visible={serverOpen} onClose={() => setServerOpen(false)} />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  center: { textAlign: "center" },
  hero: { alignItems: "center", paddingVertical: 24, overflow: "hidden" },
  decoA: { position: "absolute", right: -10, top: -12, transform: [{ rotate: "22deg" }] },
  decoB: { position: "absolute", left: 18, bottom: 14, transform: [{ rotate: "-18deg" }] },
  roleBadge: { alignSelf: "center", marginTop: 10 },
  signOut: { marginTop: 24 },
  footer: { alignItems: "center", gap: 4, marginTop: 28 },
  footerPaw: { width: 34, height: 34, alignItems: "center", justifyContent: "center", marginBottom: 4 },
});
