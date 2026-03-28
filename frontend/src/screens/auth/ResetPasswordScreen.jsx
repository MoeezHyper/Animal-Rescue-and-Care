import React, { useState } from 'react';
import { View, Text, StyleSheet, ScrollView, Alert } from 'react-native';
import { useTheme } from '../../context/ThemeContext';
import { authApi } from '../../api/index';
import { Input } from '../../components/Input';
import { Button } from '../../components/Button';

export default function ResetPasswordScreen({ navigation, route }) {
  const { theme } = useTheme();
  const [token, setToken] = useState(route?.params?.token || '');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [loading, setLoading] = useState(false);
  const [done, setDone] = useState(false);

  const reset = async () => {
    if (!token) return Alert.alert('Error', 'Invalid reset token');
    if (!password) return Alert.alert('Error', 'Please enter a password');
    if (password !== confirm) return Alert.alert('Error', 'Passwords do not match');
    if (password.length < 8) return Alert.alert('Error', 'Minimum 8 characters');
    setLoading(true);
    try {
      await authApi.resetPassword({ token, newPassword: password });
      setDone(true);
    } catch (err) { Alert.alert('Error', err.message); }
    finally { setLoading(false); }
  };

  if (done) return (
    <View style={[styles.successScreen, { backgroundColor: theme.background }]}>
      <Text style={styles.emoji}>✅</Text>
      <Text style={[styles.successTitle, { color: theme.text }]}>Password Reset!</Text>
      <Text style={[styles.successText, { color: theme.textSecondary }]}>You can now sign in with your new password.</Text>
      <Button title="Back to Login" onPress={() => navigation.navigate('Login')} style={{ marginTop: 24, width: '100%' }} />
    </View>
  );

  return (
    <ScrollView style={{ flex: 1, backgroundColor: theme.background }} contentContainerStyle={styles.container}>
      <Text style={styles.emoji}>🔐</Text>
      <Text style={[styles.title, { color: theme.text }]}>Reset Password</Text>
      <Input label="Reset Token" placeholder="Paste your token here" value={token} onChangeText={setToken} />
      <Input label="New Password" placeholder="Min 8 characters" value={password} onChangeText={setPassword} secureTextEntry />
      <Input label="Confirm Password" placeholder="Repeat password" value={confirm} onChangeText={setConfirm} secureTextEntry />
      <Button title="Reset Password" onPress={reset} loading={loading} size="lg" style={{ marginTop: 8 }} />
      <Button title="Back to Login" onPress={() => navigation.navigate('Login')} variant="ghost" style={{ marginTop: 8 }} />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flexGrow: 1, paddingHorizontal: 28, paddingTop: 80, paddingBottom: 40 },
  successScreen: { flex: 1, justifyContent: 'center', alignItems: 'center', padding: 32 },
  emoji: { fontSize: 56, textAlign: 'center', marginBottom: 16 },
  title: { fontSize: 26, fontWeight: '800', textAlign: 'center', marginBottom: 24 },
  successTitle: { fontSize: 28, fontWeight: '800', marginBottom: 8 },
  successText: { fontSize: 15, textAlign: 'center' },
});
