import React, { useState } from "react";
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  Alert,
  Animated,
  StatusBar,
} from "react-native";
import { LinearGradient } from "expo-linear-gradient";
import { useAuth } from "../../context/AuthContext";
import { Button } from "../../components/Button";

const ROLES = [
  {
    key: "user",
    label: "Pet Owner",
    emoji: "👤",
    desc: "Track your pet's health, nutrition, and vaccinations",
  },
  {
    key: "vet",
    label: "Veterinarian",
    emoji: "🩺",
    desc: "Manage appointments and provide medical care",
  },
  {
    key: "ngo",
    label: "NGO Worker",
    emoji: "🏢",
    desc: "Coordinate rescues and manage adoption listings",
  },
];

export default function RoleSelectionScreen() {
  const { confirmGoogleRole, logout } = useAuth();
  const [selectedRole, setSelectedRole] = useState(null);
  const [loading, setLoading] = useState(false);

  const handleContinue = async () => {
    if (!selectedRole) {
      Alert.alert("Select a Role", "Please choose your role to continue.");
      return;
    }
    setLoading(true);
    try {
      await confirmGoogleRole(selectedRole);
    } catch (err) {
      Alert.alert("Error", err.message || "Failed to set role. Please retry.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <View style={styles.container}>
      <StatusBar barStyle="light-content" />
      <LinearGradient
        colors={["#052e16", "#16a34a", "#22d3ee"]}
        start={{ x: 0, y: 0 }}
        end={{ x: 1, y: 1 }}
        style={StyleSheet.absoluteFill}
      />

      {/* Decorative circles */}
      <View
        style={[
          styles.circle,
          styles.circleTopRight,
          { borderColor: "rgba(255,255,255,0.15)" },
        ]}
      />
      <View
        style={[
          styles.circle,
          styles.circleBottomLeft,
          { borderColor: "rgba(255,255,255,0.1)" },
        ]}
      />

      <View style={styles.content}>
        <Text style={styles.emoji}>🐾</Text>
        <Text style={styles.title}>Almost There!</Text>
        <Text style={styles.subtitle}>
          Tell us how you'll be using{"\n"}Animal Rescue & Care
        </Text>

        <View style={styles.roleList}>
          {ROLES.map((role) => {
            const isSelected = selectedRole === role.key;
            return (
              <TouchableOpacity
                key={role.key}
                activeOpacity={0.85}
                onPress={() => setSelectedRole(role.key)}
                style={[
                  styles.roleCard,
                  isSelected && styles.roleCardSelected,
                ]}
              >
                <View style={styles.roleHeader}>
                  <Text style={styles.roleEmoji}>{role.emoji}</Text>
                  <View style={styles.roleTextWrap}>
                    <Text
                      style={[
                        styles.roleLabel,
                        isSelected && styles.roleLabelSelected,
                      ]}
                    >
                      {role.label}
                    </Text>
                    <Text
                      style={[
                        styles.roleDesc,
                        isSelected && styles.roleDescSelected,
                      ]}
                    >
                      {role.desc}
                    </Text>
                  </View>
                  <View
                    style={[
                      styles.radio,
                      isSelected && styles.radioSelected,
                    ]}
                  >
                    {isSelected && <View style={styles.radioDot} />}
                  </View>
                </View>
              </TouchableOpacity>
            );
          })}
        </View>

        <TouchableOpacity
          style={[
            styles.continueBtn,
            !selectedRole && styles.continueBtnDisabled,
          ]}
          onPress={handleContinue}
          disabled={loading || !selectedRole}
          activeOpacity={0.85}
        >
          {loading ? (
            <Text style={styles.continueBtnText}>Setting up…</Text>
          ) : (
            <Text style={styles.continueBtnText}>Continue</Text>
          )}
        </TouchableOpacity>

        <TouchableOpacity
          onPress={() =>
            logout().catch((err) => Alert.alert("Error", err.message))
          }
          disabled={loading}
          style={styles.switchAccountBtn}
        >
          <Text style={styles.switchAccountText}>Use a different account</Text>
        </TouchableOpacity>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  content: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    paddingHorizontal: 28,
    paddingTop: 60,
    paddingBottom: 40,
  },
  emoji: { fontSize: 56, marginBottom: 12 },
  title: {
    fontSize: 30,
    fontWeight: "900",
    color: "#fff",
    textAlign: "center",
    marginBottom: 8,
  },
  subtitle: {
    fontSize: 15,
    color: "rgba(255,255,255,0.8)",
    textAlign: "center",
    lineHeight: 22,
    marginBottom: 36,
  },
  roleList: { width: "100%", gap: 12, marginBottom: 32 },
  roleCard: {
    backgroundColor: "rgba(255,255,255,0.15)",
    borderRadius: 16,
    paddingVertical: 16,
    paddingHorizontal: 18,
    borderWidth: 2,
    borderColor: "rgba(255,255,255,0.2)",
  },
  roleCardSelected: {
    backgroundColor: "rgba(255,255,255,0.95)",
    borderColor: "#16a34a",
  },
  roleHeader: {
    flexDirection: "row",
    alignItems: "center",
  },
  roleEmoji: { fontSize: 32, marginRight: 14 },
  roleTextWrap: { flex: 1 },
  roleLabel: {
    fontSize: 17,
    fontWeight: "700",
    color: "#fff",
    marginBottom: 2,
  },
  roleLabelSelected: { color: "#052e16" },
  roleDesc: {
    fontSize: 12,
    color: "rgba(255,255,255,0.7)",
    lineHeight: 16,
  },
  roleDescSelected: { color: "#4b5563" },
  radio: {
    width: 22,
    height: 22,
    borderRadius: 11,
    borderWidth: 2,
    borderColor: "rgba(255,255,255,0.5)",
    alignItems: "center",
    justifyContent: "center",
  },
  radioSelected: {
    borderColor: "#16a34a",
  },
  radioDot: {
    width: 12,
    height: 12,
    borderRadius: 6,
    backgroundColor: "#16a34a",
  },
  continueBtn: {
    backgroundColor: "#fff",
    borderRadius: 14,
    paddingVertical: 16,
    paddingHorizontal: 60,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.2,
    shadowRadius: 8,
    elevation: 5,
    width: "100%",
    alignItems: "center",
  },
  continueBtnDisabled: {
    opacity: 0.5,
  },
  continueBtnText: {
    color: "#16a34a",
    fontSize: 17,
    fontWeight: "800",
    letterSpacing: 0.3,
  },
  switchAccountBtn: { marginTop: 16, paddingVertical: 8 },
  switchAccountText: { color: "rgba(255,255,255,0.85)", fontSize: 14 },
  circle: { position: "absolute", borderRadius: 999, borderWidth: 60 },
  circleTopRight: { width: 280, height: 280, top: -100, right: -100 },
  circleBottomLeft: { width: 200, height: 200, bottom: -60, left: -80 },
});
