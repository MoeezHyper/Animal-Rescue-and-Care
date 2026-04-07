import React from "react";
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  TouchableOpacity,
} from "react-native";
import { useTheme } from "../context/ThemeContext";
import { useAuth } from "../context/AuthContext";
import { Card } from "../components/Card";

export default function ProfileScreen() {
  const { theme } = useTheme();
  const { user, logout } = useAuth();

  const fullName =
    user?.user_metadata?.full_name ||
    user?.user_metadata?.name ||
    user?.name ||
    "User";

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: theme.background }}
      contentContainerStyle={styles.container}
    >
      <Text style={[styles.title, { color: theme.text }]}>Profile</Text>

      <Card style={styles.card}>
        <Text style={[styles.label, { color: theme.textSecondary }]}>Name</Text>
        <Text style={[styles.value, { color: theme.text }]}>{fullName}</Text>

        <Text style={[styles.label, { color: theme.textSecondary }]}>
          Email
        </Text>
        <Text style={[styles.value, { color: theme.text }]}>
          {user?.email || "-"}
        </Text>

        <Text style={[styles.label, { color: theme.textSecondary }]}>Role</Text>
        <Text style={[styles.value, { color: theme.text }]}>
          {user?.role || "user"}
        </Text>
      </Card>

      <TouchableOpacity
        onPress={logout}
        style={[styles.logoutBtn, { backgroundColor: theme.primaryLight }]}
        activeOpacity={0.8}
      >
        <Text style={[styles.logoutText, { color: theme.primary }]}>
          Logout
        </Text>
      </TouchableOpacity>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { padding: 20, paddingTop: 60, paddingBottom: 40 },
  title: { fontSize: 24, fontWeight: "800", marginBottom: 16 },
  card: { marginBottom: 16 },
  label: { fontSize: 12, marginBottom: 4 },
  value: { fontSize: 16, fontWeight: "600", marginBottom: 12 },
  logoutBtn: {
    borderRadius: 12,
    paddingVertical: 12,
    alignItems: "center",
  },
  logoutText: { fontSize: 14, fontWeight: "700" },
});
