// Profile → About & updates: the installed version, a "Check for updates"
// button (Android release builds, see services/appUpdate.js), what's new in an
// available update, and a few build details.
import React, { useRef } from "react";
import { Image, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import * as Application from "expo-application";
import { Ionicons } from "@expo/vector-icons";
import { useTheme } from "../../context/ThemeContext";
import { useAuth } from "../../context/AuthContext";
import { useAppUpdate } from "../../hooks/useAppUpdate";
import { checkForUpdate, openSheet } from "../../services/appUpdate";
import { DEV_TOOLS_ALWAYS, DEV_TOOLS_AVAILABLE, isDevToolsUnlocked, setDevToolsUnlocked } from "../../utils/devTools";
import {
  Screen,
  ScreenHeader,
  Card,
  Button,
  ListRow,
  Divider,
  SectionTitle,
  ProgressBar,
  FadeInView,
  useToast,
} from "../../ui";

const APP_ICON = require("../../../assets/icon.png");
const APP_NAME = "Integrated Animal Welfare and Rescue System";
// Phases in which the update sheet (download / install) is the next step.
const SHEET_PHASES = ["available", "downloading", "verifying", "ready", "needsPermission", "installing"];

const formatDay = (iso) => {
  const d = iso ? new Date(iso) : null;
  return d && !Number.isNaN(d.getTime())
    ? d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })
    : null;
};

// What the status card says for the updater's current state.
function statusFor(update) {
  if (!update.enabled) {
    if (__DEV__) return { icon: "construct-outline", tone: "lavender", title: "Development build", text: "Updates are turned off while developing." };
    return Platform.OS === "android"
      ? { icon: "information-circle-outline", tone: "sky", title: "Updates aren't available in this build", text: "Install a release build to get updates in the app." }
      : { icon: "information-circle-outline", tone: "sky", title: "Updates come from your install source", text: "On iPhone, install new versions the same way you installed this app." };
  }
  const m = update.manifest;
  if (update.checking) return { icon: "sync-outline", tone: "sky", title: "Checking for updates...", text: "This only takes a moment." };
  switch (update.phase) {
    case "downloading":
      return { icon: "cloud-download-outline", tone: "sky", title: `Downloading v${m?.versionName || ""}`, text: "You can keep using the app." };
    case "verifying":
      return { icon: "shield-checkmark-outline", tone: "sky", title: "Checking the download", text: "Making sure the update is genuine." };
    case "ready":
    case "needsPermission":
      return { icon: "checkmark-circle-outline", tone: "mint", title: "Update ready to install", text: `Version ${m?.versionName || ""} is downloaded.` };
    case "installing":
      return { icon: "hourglass-outline", tone: "butter", title: "Installing...", text: "Follow the prompt on your screen." };
    case "available":
      return { icon: "gift-outline", tone: "peach", title: `Update available: v${m?.versionName || ""}`, text: update.mandatory ? "This update is required to keep using the app." : "Get the latest fixes and features." };
    case "upToDate":
      return { icon: "checkmark-done-outline", tone: "mint", title: "You're up to date", text: "You have the latest version." };
    default:
      return update.lastResult === "error"
        ? { icon: "cloud-offline-outline", tone: "rose", title: "Couldn't check for updates", text: "Check your connection and try again." }
        : { icon: "cloud-outline", tone: "sky", title: "Check for updates", text: "Tap the button below to look for a new version." };
  }
}

export default function AppInfoScreen() {
  const { theme, type, radius } = useTheme();
  const { role } = useAuth();
  // Only pet owners and admins run AI health checks.
  const showsAiRow = role === "user" || role === "admin";
  const update = useAppUpdate();
  const toast = useToast();
  // Debug builds: 5 quick taps on the version show or hide the Developer
  // section in Profile.
  const taps = useRef({ n: 0, at: 0 });
  const onVersionTap = () => {
    if (!DEV_TOOLS_AVAILABLE || DEV_TOOLS_ALWAYS) return;
    const now = Date.now();
    taps.current = { n: now - taps.current.at < 600 ? taps.current.n + 1 : 1, at: now };
    if (taps.current.n < 5) return;
    taps.current = { n: 0, at: 0 };
    const on = !isDevToolsUnlocked();
    setDevToolsUnlocked(on);
    toast.success(on ? "Developer options are on (see Profile)." : "Developer options are hidden.");
  };

  const versionName = update.installed?.versionName || Application.nativeApplicationVersion || "1.0.0";
  const versionCode = update.installed?.versionCode ?? Application.nativeBuildVersion;
  const status = statusFor(update);
  const p = theme.pastel[status.tone] || theme.pastel.mint;
  const m = update.manifest;
  const sheetNext = !!m && SHEET_PHASES.includes(update.phase);
  const progress = update.phase === "downloading" && update.progress
    ? update.progress.written / (update.progress.total || 1)
    : null;

  const onCheck = async () => {
    if (update.checking) return;
    const res = await checkForUpdate({ manual: true });
    if (res.status === "available") openSheet();
    else if (res.status === "upToDate") toast.success(`You're up to date (v${res.versionName || versionName}).`);
    else if (res.message) toast.error(res.message);
  };

  const osLabel = Platform.OS === "ios" ? `iOS ${Platform.Version}` : `Android ${Platform.constants?.Release || Platform.Version}`;

  return (
    <Screen pattern>
      <ScreenHeader title="About & updates" subtitle="Version and app details" />

      <FadeInView index={0}>
        <Card style={styles.hero}>
          <Image source={APP_ICON} style={[styles.icon, { borderRadius: radius.lg }]} accessibilityIgnoresInvertColors />
          <Text style={[type.title, styles.center, { color: theme.text }]}>{APP_NAME}</Text>
          <Pressable onPress={onVersionTap} hitSlop={8} accessible={false}>
            <Text style={[type.small, styles.center, { color: theme.textSecondary }]}>
              Version {versionName}
              {versionCode ? ` (build ${versionCode})` : ""}
            </Text>
          </Pressable>
        </Card>
      </FadeInView>

      <SectionTitle title="Updates" icon="cloud-download-outline" />
      <FadeInView index={1}>
        <Card>
          <View style={styles.statusRow} accessible accessibilityLabel={`${status.title}. ${status.text}`}>
            <View style={[styles.statusIcon, { backgroundColor: p.bg, borderRadius: radius.md }]}>
              <Ionicons name={status.icon} size={22} color={p.fg} />
            </View>
            <View style={styles.flex}>
              <Text style={[type.title, { color: theme.text }]}>{status.title}</Text>
              <Text style={[type.small, { color: theme.textSecondary }]}>{status.text}</Text>
            </View>
          </View>
          {progress != null ? (
            <View style={styles.progress}>
              <ProgressBar value={progress} height={8} accessibilityLabel={`Downloading, ${Math.floor(progress * 100)}%`} />
              <Text style={[type.caption, { color: theme.textSecondary }]}>{Math.floor(progress * 100)}%</Text>
            </View>
          ) : null}
          {update.enabled ? (
            sheetNext ? (
              <Button
                title={update.phase === "available" ? "Download update" : "View update"}
                icon="arrow-down-circle-outline"
                onPress={openSheet}
                fullWidth
                style={styles.cta}
              />
            ) : (
              <Button
                title={update.checking ? "Checking..." : "Check for updates"}
                icon="refresh"
                onPress={onCheck}
                loading={update.checking}
                disabled={update.checking}
                fullWidth
                style={styles.cta}
              />
            )
          ) : null}
        </Card>
      </FadeInView>

      {sheetNext && m?.notes ? (
        <>
          <SectionTitle title={`What's new in ${m.versionName}`} icon="sparkles-outline" />
          <FadeInView index={2}>
            <Card>
              <Text style={[type.small, { color: theme.text }]}>{m.notes}</Text>
              {formatDay(m.publishedAt) ? (
                <Text style={[type.caption, styles.published, { color: theme.textMuted }]}>
                  Released {formatDay(m.publishedAt)}
                </Text>
              ) : null}
            </Card>
          </FadeInView>
        </>
      ) : null}

      <SectionTitle title="Details" icon="information-circle-outline" />
      <FadeInView index={3}>
        <Card padding={4}>
          <ListRow icon="phone-portrait-outline" tone="sky" title="Device" subtitle={osLabel} />
          <Divider inset />
          <ListRow
            icon="cube-outline"
            tone="lavender"
            title="Build"
            subtitle={__DEV__ ? "Development" : "Release"}
          />
          {showsAiRow ? (
            <>
              <Divider inset />
              <ListRow
                icon="hardware-chip-outline"
                tone="mint"
                title="AI checks"
                subtitle="Run on this device, even offline"
              />
            </>
          ) : null}
        </Card>
      </FadeInView>

      <Text style={[type.caption, styles.footer, { color: theme.textMuted }]}>Made with 💚 for every paw{' '}</Text>
    </Screen>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  center: { textAlign: "center" },
  hero: { alignItems: "center", paddingVertical: 22, gap: 6 },
  icon: { width: 72, height: 72, marginBottom: 6 },
  statusRow: { flexDirection: "row", alignItems: "center", gap: 12 },
  statusIcon: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  progress: { marginTop: 14, gap: 4 },
  cta: { marginTop: 16 },
  published: { marginTop: 10 },
  footer: { textAlign: "center", marginTop: 24 },
});
