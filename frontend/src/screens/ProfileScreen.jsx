import React, { useState } from "react";
import { View, Text, StyleSheet, Alert, Switch, Platform, Linking, Share } from "react-native";
import * as Application from "expo-application";
import Animated from "react-native-reanimated";
import { useTheme } from "../context/ThemeContext";
import { useAuth } from "../context/AuthContext";
import { getErrorMessage } from "../api/axiosClient";
import { PendingSyncBanner } from "../components/PendingSyncBanner";
import { useAppUpdate } from "../hooks/useAppUpdate";
import { useServerAddress } from "../hooks/useServerAddress";
import { useRegion } from "../hooks/useRegion";
import { regionSummary } from "../services/region";
import { displayAddress } from "../services/serverAddress";
import ServerAddressSheet from "../components/ServerAddressSheet";
import { clearQueryCache } from "../utils/queryCache";
import { useDevToolsVisible } from "../utils/devTools";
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
  TabFocusBurst,
  FadeInView,
  fadeIn,
  useEntranceAllowed,
  useToast,
} from "../ui";

// Role → label, icon and pastel for the badge.
const REPO_URL = "https://github.com/MoeezHyper/Animal-Rescue-and-Care";
// Debug builds and the iOS emulator test build only (see MainNavigator).

const ROLE_META = {
  user: { label: "Pet Owner", icon: "paw", tone: "mint", emoji: "🐾" },
  vet: { label: "Veterinarian", icon: "medkit", tone: "sky", emoji: "🩺" },
  ngo: { label: "NGO Worker", icon: "business", tone: "rose", emoji: "🏢" },
  admin: { label: "Admin", icon: "shield-checkmark", tone: "lavender", emoji: "🛡️" },
};

export default function ProfileScreen({ navigation }) {
  const { theme, type, radius, isDark, toggleTheme } = useTheme();
  const devTools = useDevToolsVisible();
  const { user, role, logout, sendPasswordResetEmail } = useAuth();
  const [signingOut, setSigningOut] = useState(false);
  const [sendingReset, setSendingReset] = useState(false);
  // The avatar fades in with the identity card, on the screen's first load only.
  const entranceOk = useEntranceAllowed();
  const toast = useToast();
  // In-app updater state (Android release builds) for the About row.
  const update = useAppUpdate();
  // Runtime backend address: a developer tool, shown only in debug/test builds.
  const server = useServerAddress();
  const [serverOpen, setServerOpen] = useState(false);
  // Settings > Region (country and currency) for the Preferences row.
  const region = useRegion();

  const signOut = async () => {
    if (signingOut) return;
    setSigningOut(true);
    try {
      await logout();
      // On success this screen unmounts (navigator switches to Login).
    } catch (err) {
      Alert.alert("Couldn't sign out", getErrorMessage(err, "Please try again."));
      setSigningOut(false);
    }
  };

  // Ask first: signing out also clears this phone's reminders for the account.
  const handleLogout = () => {
    if (signingOut) return;
    Alert.alert(
      "Sign out?",
      role === "user" ? "Reminders on this phone stop until you sign in again." : undefined,
      [
        { text: "Cancel", style: "cancel" },
        { text: "Sign out", style: "destructive", onPress: signOut },
      ],
    );
  };

  // Password change goes through the same email link as "Forgot password",
  // so it also works for accounts created with Google.
  const handleChangePassword = () => {
    if (sendingReset || !user?.email) return;
    Alert.alert(
      "Change password",
      `We'll email a link to ${user.email} so you can set a new password.`,
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Send link",
          onPress: async () => {
            setSendingReset(true);
            try {
              await sendPasswordResetEmail(user.email);
              toast.success("Check your email for the link to set a new password.");
            } catch (err) {
              toast.error(getErrorMessage(err, "Couldn't send the email. Please try again."));
            } finally {
              setSendingReset(false);
            }
          },
        },
      ],
    );
  };

  const handleClearCache = () => {
    Alert.alert(
      "Clear cached data?",
      "Saved copies of lists and dashboards on this phone are removed and loaded again from the server. Your account and records are not affected.",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Clear",
          style: "destructive",
          onPress: async () => {
            await clearQueryCache();
            toast.success("Cached data cleared");
          },
        },
      ],
    );
  };

  const handleShare = () => {
    Share.share({
      message: `Help animals near you with the Integrated Animal Welfare and Rescue System app: ${REPO_URL}/releases/latest`,
    }).catch(() => {});
  };

  const handleReportProblem = () => {
    Linking.openURL(`${REPO_URL}/issues/new`).catch(() => toast.error("Couldn't open the browser."));
  };

  const fullName =
    user?.user_metadata?.full_name ||
    user?.user_metadata?.name ||
    user?.name ||
    "User";

  const versionName = update.installed?.versionName || Application.nativeApplicationVersion || "1.0.0";
  const updateNote = (() => {
    if (!update.enabled) return null;
    if (update.checking) return "Checking...";
    switch (update.phase) {
      case "downloading":
      case "verifying":
        return "Downloading update";
      case "ready":
      case "needsPermission":
        return "Update ready to install";
      case "available":
        return update.manifest ? `Update available: v${update.manifest.versionName}` : "Update available";
      case "upToDate":
        return "Up to date";
      default:
        return null;
    }
  })();
  const updatePending = ["available", "downloading", "verifying", "ready", "needsPermission"].includes(update.phase);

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
              {/* Friendly wave + sparkle ring each time the Profile tab opens. */}
              <TabFocusBurst kind="profile">
                <Avatar name={fullName} size={84} tone={meta.tone} ring />
              </TabFocusBurst>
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
            <Divider inset />
            <ListRow
              icon="key-outline"
              tone="butter"
              title="Change password"
              subtitle="We'll email you a secure link"
              chevron
              disabled={sendingReset || !user?.email}
              right={sendingReset ? <PawSpinner size={16} color={theme.primary} /> : undefined}
              onPress={handleChangePassword}
            />
          </Card>
        </FadeInView>

        {/* Preferences */}
        <SectionTitle title="Preferences" icon="options-outline" />
        <FadeInView index={2}>
          <Card padding={4}>
            <ListRow
              icon={isDark ? "moon" : "sunny-outline"}
              tone={isDark ? "lavender" : "butter"}
              title="Dark mode"
              subtitle={isDark ? "Easy on the eyes at night" : "Bright and cheerful"}
              right={
                <Switch
                  style={{ alignSelf: 'center' }} // iOS puts it at the top of the row otherwise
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
              icon="globe-outline"
              tone="sky"
              title="Region"
              subtitle={regionSummary(region)}
              chevron
              accessibilityLabel={`Region. ${regionSummary(region)}`}
              onPress={() => navigation.navigate("Region")}
            />
          </Card>
        </FadeInView>

        {/* App & support */}
        <SectionTitle title="App & support" icon="apps-outline" />
        <FadeInView index={3}>
          <Card padding={4}>
            <ListRow
              icon="information-circle-outline"
              tone="mint"
              title="About & updates"
              subtitle={updateNote ? `Version ${versionName} · ${updateNote}` : `Version ${versionName}`}
              right={updatePending ? <Badge label="New" tone="peach" size="sm" /> : undefined}
              chevron
              accessibilityLabel={`About and updates. Version ${versionName}${updateNote ? `. ${updateNote}` : ""}`}
              onPress={() => navigation.navigate("AppInfo")}
            />
            {Platform.OS === "android" ? (
              <>
                <Divider inset />
                <ListRow
                  icon="share-social-outline"
                  tone="sky"
                  title="Share the app"
                  subtitle="Invite friends to help animals"
                  chevron
                  onPress={handleShare}
                />
              </>
            ) : null}
            <Divider inset />
            <ListRow
              icon="bug-outline"
              tone="rose"
              title="Report a problem"
              subtitle="Tell us what went wrong"
              chevron
              onPress={handleReportProblem}
            />
            <Divider inset />
            <ListRow
              icon="trash-bin-outline"
              tone="peach"
              title="Clear cached data"
              subtitle="Reload lists fresh from the server"
              chevron
              onPress={handleClearCache}
            />
          </Card>
        </FadeInView>

        {/* Developer tools: iOS emulator test build, or a debug build after
            tapping the version 5 times on About & updates (utils/devTools). */}
        {devTools && (
          <>
            <SectionTitle title="Developer" icon="construct-outline" />
            <FadeInView index={4}>
              <Card padding={4}>
                <ListRow
                  icon="flask-outline"
                  tone="lavender"
                  title="On-device AI self-test"
                  subtitle="Run every model on the bundled samples"
                  onPress={() => navigation?.navigate("HomeTab", { screen: "OnDeviceSelfTest" })}
                />
                <Divider inset />
                <ListRow
                  icon="server-outline"
                  tone="sky"
                  title="Server address"
                  subtitle={`${displayAddress(server.url)} · ${server.isDefault ? "Default" : "Custom"}`}
                  chevron
                  onPress={() => setServerOpen(true)}
                />
              </Card>
            </FadeInView>
          </>
        )}

        {/* Sign out */}
        <FadeInView index={5}>
          <Card padding={4} style={styles.signOut}>
            <ListRow
              icon="log-out-outline"
              title={signingOut ? "Signing out..." : "Sign out"}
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
      {devTools ? <ServerAddressSheet visible={serverOpen} onClose={() => setServerOpen(false)} /> : null}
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
