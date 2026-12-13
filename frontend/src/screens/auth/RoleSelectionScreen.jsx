import React, { useEffect, useRef, useState } from "react";
import { View, Text, StyleSheet, Pressable, Alert } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import Animated, {
  FadeInDown,
  ZoomIn,
  interpolateColor,
  useAnimatedStyle,
  useSharedValue,
  withSequence,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import { useAuth } from "../../context/AuthContext";
import { useTheme } from "../../context/ThemeContext";
import {
  Screen,
  Button,
  Mascot,
  PawIcon,
  AnimatedPressable,
  usePressScale,
  enteringFor,
} from "../../ui";
import { getErrorMessage } from "../../api/axiosClient";

const ROLES = [
  {
    key: "user",
    label: "Pet Owner",
    icon: "paw",
    tone: "mint",
    desc: "Track your pet's health, nutrition, and vaccinations",
  },
  {
    key: "vet",
    label: "Veterinarian",
    icon: "medkit",
    tone: "sky",
    desc: "Manage appointments and provide medical care",
  },
  {
    key: "ngo",
    label: "NGO Worker",
    icon: "business",
    tone: "peach",
    desc: "Coordinate rescues and manage adoption listings",
  },
];

// Full-width selectable role card: fill + border animate, the icon pops and
// the radio dot springs in when chosen.
function RoleCard({ role, selected, onPress, index, disabled }) {
  const { theme, type, radius, motion, shadow } = useTheme();
  const { animatedStyle, handlers } = usePressScale(0.97, disabled);
  const on = useSharedValue(selected ? 1 : 0);
  const pop = useSharedValue(1);
  const p = theme.pastel[role.tone];

  useEffect(() => {
    on.value = withTiming(selected ? 1 : 0, { duration: motion.duration.base });
    if (selected) {
      pop.value = withSequence(withTiming(1.16, { duration: 120 }), withSpring(1, motion.springBouncy));
    }
  }, [selected, on, pop, motion.duration.base, motion.springBouncy]);

  const offBg = theme.surface;
  const onBg = theme.primaryLight;
  const offBorder = theme.border;
  const onBorder = theme.primary;
  const fillStyle = useAnimatedStyle(() => ({
    backgroundColor: interpolateColor(on.value, [0, 1], [offBg, onBg]),
    borderColor: interpolateColor(on.value, [0, 1], [offBorder, onBorder]),
  }));
  const iconStyle = useAnimatedStyle(() => ({ transform: [{ scale: pop.value }] }));
  const dotStyle = useAnimatedStyle(() => ({
    opacity: on.value,
    transform: [{ scale: on.value }],
  }));

  return (
    <Animated.View entering={enteringFor(index, { delay: 300 })}>
      <AnimatedPressable
        onPress={onPress}
        disabled={disabled}
        {...handlers}
        accessibilityRole="radio"
        accessibilityLabel={`${role.label}. ${role.desc}`}
        accessibilityState={{ selected, checked: selected, disabled }}
        style={[styles.roleCard, { borderRadius: radius.lg }, shadow.sm, fillStyle, animatedStyle]}
      >
        <Animated.View style={[styles.roleIcon, { backgroundColor: p.bg, borderRadius: radius.md }, iconStyle]}>
          <Ionicons name={role.icon} size={24} color={p.fg} />
        </Animated.View>
        <View style={styles.flex}>
          <Text style={[type.title, { color: selected ? theme.primary : theme.text }]}>{role.label}</Text>
          <Text style={[type.small, styles.roleDesc, { color: theme.textSecondary }]}>{role.desc}</Text>
        </View>
        <View style={[styles.radio, { borderColor: selected ? theme.primary : theme.borderStrong }]}>
          <Animated.View style={[styles.radioDot, { backgroundColor: theme.primary }, dotStyle]} />
        </View>
      </AnimatedPressable>
    </Animated.View>
  );
}

export default function RoleSelectionScreen() {
  const { theme, type } = useTheme();
  const { confirmGoogleRole, logout } = useAuth();
  const [selectedRole, setSelectedRole] = useState(null);
  const [loading, setLoading] = useState(false);
  const busyRef = useRef(false);

  const handleContinue = async () => {
    if (!selectedRole) {
      Alert.alert("Select a Role", "Please choose your role to continue.");
      return;
    }
    if (busyRef.current) return;
    busyRef.current = true;
    setLoading(true);
    try {
      await confirmGoogleRole(selectedRole);
    } catch (err) {
      Alert.alert("Error", getErrorMessage(err, "Failed to set role. Please retry."));
    } finally {
      busyRef.current = false;
      setLoading(false);
    }
  };

  return (
    <Screen edges={["top", "bottom"]} pattern contentContainerStyle={styles.content}>
      <View>
        <View style={styles.hero}>
          <Animated.View
            entering={ZoomIn.springify().damping(14)}
            style={[styles.halo, { backgroundColor: theme.primaryLight, borderColor: theme.primarySoft }]}
          >
            <Mascot name="paw" size={96} />
          </Animated.View>
          <Animated.Text
            entering={FadeInDown.delay(120).springify().damping(18)}
            style={[type.h1, styles.center, { color: theme.text }]}
            accessibilityRole="header"
          >
            Almost There!
          </Animated.Text>
          <Animated.Text
            entering={FadeInDown.delay(180).springify().damping(18)}
            style={[type.body, styles.center, styles.subtitle, { color: theme.textSecondary }]}
          >
            Tell us how you'll be using the Integrated Animal Welfare and Rescue System
          </Animated.Text>
        </View>

        <Animated.View entering={FadeInDown.delay(240).springify().damping(18)} style={styles.listHead}>
          <PawIcon size={14} color={theme.primary} />
          <Text style={[type.smallStrong, styles.flex, { color: theme.textSecondary }]}>
            Pick the one that fits you best
          </Text>
        </Animated.View>

        <View style={styles.roleList} accessibilityRole="radiogroup">
          {ROLES.map((role, i) => (
            <RoleCard
              key={role.key}
              role={role}
              index={i}
              selected={selectedRole === role.key}
              onPress={() => setSelectedRole(role.key)}
              disabled={loading}
            />
          ))}
        </View>
      </View>

      <Animated.View entering={FadeInDown.delay(480).springify().damping(18)} style={styles.actions}>
        <Button
          title={loading ? "Setting up…" : "Continue"}
          iconRight={loading ? undefined : "arrow-forward"}
          onPress={handleContinue}
          loading={loading}
          disabled={!selectedRole}
          size="lg"
          fullWidth
        />

        <Pressable
          onPress={() =>
            logout().catch((err) => Alert.alert("Error", getErrorMessage(err)))
          }
          disabled={loading}
          hitSlop={8}
          accessibilityRole="button"
          accessibilityState={{ disabled: loading }}
          style={({ pressed }) => [
            styles.switchAccountBtn,
            { opacity: loading ? 0.5 : pressed ? 0.6 : 1 },
          ]}
        >
          <Ionicons name="swap-horizontal" size={16} color={theme.textSecondary} />
          <Text style={[type.bodyStrong, { color: theme.textSecondary }]}>Use a different account{' '}</Text>
        </Pressable>
      </Animated.View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  content: { justifyContent: "space-between" },
  flex: { flex: 1 },
  center: { textAlign: "center" },
  hero: { alignItems: "center", paddingTop: 24, marginBottom: 24 },
  halo: {
    width: 120,
    height: 120,
    borderRadius: 60,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 16,
  },
  subtitle: { marginTop: 6, paddingHorizontal: 12 },
  listHead: { flexDirection: "row", alignItems: "center", gap: 6, marginBottom: 10 },
  roleList: { gap: 12 },
  roleCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
    paddingVertical: 16,
    paddingHorizontal: 16,
    borderWidth: 1.5,
  },
  roleIcon: { width: 48, height: 48, alignItems: "center", justifyContent: "center" },
  roleDesc: { marginTop: 2 },
  radio: {
    width: 24,
    height: 24,
    borderRadius: 12,
    borderWidth: 2,
    alignItems: "center",
    justifyContent: "center",
  },
  radioDot: { width: 12, height: 12, borderRadius: 6 },
  actions: { marginTop: 28 },
  switchAccountBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    alignSelf: "center",
    paddingVertical: 12,
    marginTop: 8,
  },
});
