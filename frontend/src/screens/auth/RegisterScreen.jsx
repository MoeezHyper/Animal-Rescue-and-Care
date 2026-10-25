import React, { useState } from "react";
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  TouchableOpacity,
  Alert,
} from "react-native";
import { useTheme } from "../../context/ThemeContext";
import { useAuth } from "../../context/AuthContext";
import { Input } from "../../components/Input";
import { Button } from "../../components/Button";

export default function RegisterScreen({ navigation }) {
  const { theme } = useTheme();
  const { register, googleLogin } = useAuth();
  const [form, setForm] = useState({
    name: "",
    email: "",
    password: "",
    confirmPassword: "",
    role: "user",
  });
  const [errors, setErrors] = useState({});
  const [loading, setLoading] = useState(false);

  const ROLES = [
    { key: "user", label: "👤 Pet Owner" },
    { key: "vet", label: "🩺 Veterinarian" },
    { key: "ngo", label: "🏢 NGO Worker" },
  ];

  const validate = () => {
    const e = {};
    if (!form.name.trim()) e.name = "Name is required";
    if (!form.email.trim()) e.email = "Email is required";
    else if (!/^\S+@\S+\.\S+$/.test(form.email.trim())) e.email = "Invalid email";
    
    const hasUpper = /[A-Z]/.test(form.password);
    const hasLower = /[a-z]/.test(form.password);
    const hasSpecial = /[!@#$%^&*(),.?":{}|<>\-_]/.test(form.password);

    if (!form.password) {
      e.password = "Password is required";
    } else if (form.password.length < 8 || !hasUpper || !hasLower || !hasSpecial) {
      e.password = "Min 8 chars, 1 special, mix of upper & lowercase";
    }
    
    if (form.password !== form.confirmPassword)
      e.confirmPassword = "Passwords do not match";
    setErrors(e);
    return Object.keys(e).length === 0;
  };

  const handleRegister = async () => {
    if (!validate()) return;
    setLoading(true);
    try {
      const data = await register(
        form.name,
        form.email,
        form.password,
        form.role,
      );
      if (data?.user && !data?.session) {
        navigation.navigate("ConfirmEmail", {
          email: form.email.trim().toLowerCase(),
        });
      }
    } catch (err) {
      Alert.alert("Registration Failed", err.message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: theme.background }}
      contentContainerStyle={styles.container}
      keyboardShouldPersistTaps="handled"
    >
      <View style={styles.header}>
        <Text style={styles.emoji}>🐾</Text>
        <Text style={[styles.title, { color: theme.text }]}>
          Create Account
        </Text>
        <Text style={[styles.subtitle, { color: theme.textSecondary }]}>
          Join our animal rescue community
        </Text>
      </View>

      <Input
        label="Full Name"
        placeholder="Enter your Name"
        value={form.name}
        onChangeText={(v) => setForm((f) => ({ ...f, name: v }))}
        autoCapitalize="words"
        error={errors.name}
      />
      <Input
        label="Email"
        placeholder="you@example.com"
        value={form.email}
        onChangeText={(v) => setForm((f) => ({ ...f, email: v }))}
        keyboardType="email-address"
        error={errors.email}
      />
      <Input
        label="Password"
        placeholder="8+ chars, upper, lower, special"
        value={form.password}
        onChangeText={(v) => setForm((f) => ({ ...f, password: v }))}
        secureTextEntry
        error={errors.password}
      />
      <Input
        label="Confirm Password"
        placeholder="Repeat password"
        value={form.confirmPassword}
        onChangeText={(v) => setForm((f) => ({ ...f, confirmPassword: v }))}
        secureTextEntry
        error={errors.confirmPassword}
      />

      <Text style={[styles.roleLabel, { color: theme.textSecondary }]}>
        I am a...
      </Text>
      <View style={styles.roleRow}>
        {ROLES.map((r) => (
          <TouchableOpacity
            key={r.key}
            onPress={() => setForm((f) => ({ ...f, role: r.key }))}
            style={[
              styles.roleBtn,
              {
                borderColor: form.role === r.key ? theme.primary : theme.border,
                backgroundColor:
                  form.role === r.key ? theme.primaryLight : theme.surface,
              },
            ]}
          >
            <Text
              style={[
                styles.roleBtnText,
                {
                  color:
                    form.role === r.key ? theme.primary : theme.textSecondary,
                },
              ]}
            >
              {r.label}
            </Text>
          </TouchableOpacity>
        ))}
      </View>

      <Button
        title="Create Account"
        onPress={handleRegister}
        loading={loading}
        size="lg"
        style={{ marginTop: 20 }}
      />

      {/* Divider */}
      <View style={styles.divider}>
        <View style={[styles.line, { backgroundColor: theme.border }]} />
        <Text style={[styles.orText, { color: theme.textSecondary }]}>or</Text>
        <View style={[styles.line, { backgroundColor: theme.border }]} />
      </View>

      {/* Google OAuth */}
      <Button
        title="🔵  Continue with Google"
        onPress={async () => {
          setLoading(true);
          try {
            await googleLogin();
          } catch (err) {
            Alert.alert("Google Sign-In Failed", err.message);
          } finally {
            setLoading(false);
          }
        }}
        variant="secondary"
        size="lg"
        disabled={loading}
      />

      <TouchableOpacity
        onPress={() => navigation.navigate("Login")}
        style={styles.footer}
      >
        <Text style={[styles.footerText, { color: theme.textSecondary }]}>
          Already have an account?{" "}
          <Text style={{ color: theme.primary, fontWeight: "700" }}>
            Sign In
          </Text>
        </Text>
      </TouchableOpacity>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: {
    flexGrow: 1,
    paddingHorizontal: 28,
    paddingTop: 80,
    paddingBottom: 40,
  },
  header: { alignItems: "center", marginBottom: 32 },
  emoji: { fontSize: 52, marginBottom: 12 },
  title: { fontSize: 26, fontWeight: "800", marginBottom: 6 },
  subtitle: { fontSize: 14 },
  roleLabel: { fontSize: 13, fontWeight: "600", marginBottom: 10 },
  roleRow: { flexDirection: "row", gap: 8, flexWrap: "wrap" },
  roleBtn: {
    flex: 1,
    minWidth: "28%",
    paddingVertical: 10,
    paddingHorizontal: 8,
    borderRadius: 12,
    borderWidth: 1.5,
    alignItems: "center",
  },
  roleBtnText: { fontSize: 12, fontWeight: "600" },
  divider: {
    flexDirection: "row",
    alignItems: "center",
    marginVertical: 20,
    gap: 14,
    width: "100%",
  },
  line: { flex: 1, height: 1 },
  orText: {
    fontSize: 13,
    textAlign: "center",
    fontWeight: "600",
    textTransform: "uppercase",
  },
  footer: { alignItems: "center", marginTop: 24 },
  footerText: { fontSize: 14 },
});
