import React, { useState } from "react";
import { View, Text, StyleSheet, Alert, Switch } from "react-native";
import Animated, { ZoomIn } from "react-native-reanimated";
import { useTheme } from "../context/ThemeContext";
import { useAuth } from "../context/AuthContext";
import { getErrorMessage } from "../api/axiosClient";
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
} from "../ui";

// Role → label, icon and pastel for the badge.
const ROLE_META = {
  user: { label: "Pet Owner", icon: "paw", tone: "mint", emoji: "🐾" },
  vet: { label: "Veterinarian", icon: "medkit", tone: "sky", emoji: "🩺" },
  ngo: { label: "NGO Worker", icon: "business", tone: "rose", emoji: "🏢" },
  admin: { label: "Admin", icon: "shield-checkmark", tone: "lavender", emoji: "🛡️" },
};

export default function ProfileScreen() {
  const { theme, type, radius, isDark, toggleTheme } = useTheme();
  const { user, role, logout } = useAuth();
  const [signingOut, setSigningOut] = useState(false);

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

  const rawRole = role;
  const meta = ROLE_META[rawRole] || ROLE_META.user;
  const displayRole = meta.label;
  const p = theme.pastel[meta.tone];

  return (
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
          <Animated.View entering={ZoomIn.delay(120).springify().damping(14)}>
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
        </Card>
      </FadeInView>

      {/* Sign out */}
      <FadeInView index={3}>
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
  );
}

const styles = StyleSheet.create({
  center: { textAlign: "center" },
  hero: { alignItems: "center", paddingVertical: 24, overflow: "hidden" },
  decoA: { position: "absolute", right: -10, top: -12, transform: [{ rotate: "22deg" }] },
  decoB: { position: "absolute", left: 18, bottom: 14, transform: [{ rotate: "-18deg" }] },
  roleBadge: { alignSelf: "center", marginTop: 10 },
  signOut: { marginTop: 24 },
  footer: { alignItems: "center", gap: 4, marginTop: 28 },
  footerPaw: { width: 34, height: 34, alignItems: "center", justifyContent: "center", marginBottom: 4 },
});
