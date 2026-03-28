import React, { useState } from 'react';
import { View, Text, StyleSheet, ScrollView, TouchableOpacity, Alert } from 'react-native';
import { useTheme } from '../context/ThemeContext';
import { donationApi } from '../api/index';
import { Card } from '../components/Card';
import { Button } from '../components/Button';
import { Input } from '../components/Input';

export default function DonationScreen({ navigation }) {
  const { theme } = useTheme();
  const [form, setForm] = useState({ amount: '', purpose: 'General', message: '', is_anonymous: false });
  const [loading, setLoading] = useState(false);
  const [success, setSuccess] = useState(false);

  const PURPOSES = ['General', 'Medical Care', 'Shelter & Food', 'Rescue Operations', 'Vaccination Drive'];
  const PRESETS = [500, 1000, 2000, 5000, 10000];

  const donate = async () => {
    if (!form.amount || parseFloat(form.amount) <= 0) return Alert.alert('Amount Required', 'Please enter a donation amount.');
    setLoading(true);
    try {
      await donationApi.create({ ...form, payment_method: 'card', transaction_id: `TXN-${Date.now()}` });
      setSuccess(true);
    } catch (err) { Alert.alert('Error', err.message); }
    finally { setLoading(false); }
  };

  if (success) return (
    <View style={[styles.successScreen, { backgroundColor: theme.background }]}>
      <Text style={styles.successEmoji}>❤️</Text>
      <Text style={[styles.successTitle, { color: theme.text }]}>Thank You!</Text>
      <Text style={[styles.successSubtitle, { color: theme.textSecondary }]}>Your donation of PKR {form.amount} for "{form.purpose}" has been recorded.</Text>
      <Button title="Make Another Donation" onPress={() => setSuccess(false)} style={{ marginTop: 24 }} />
    </View>
  );

  return (
    <ScrollView style={{ flex: 1, backgroundColor: theme.background }} contentContainerStyle={styles.container}>
      <Text style={[styles.title, { color: theme.text }]}>💰 Donate</Text>
      <Text style={[styles.subtitle, { color: theme.textSecondary }]}>Every contribution helps us save more animals</Text>

      {/* Impact Banner */}
      <Card style={[styles.banner, { backgroundColor: theme.primaryLight }]}>
        <Text style={styles.bannerEmoji}>🐾</Text>
        <Text style={[styles.bannerText, { color: theme.primary }]}>
          Your donation funds vet care, rescue operations, shelter, and food for animals in need.
        </Text>
      </Card>

      {/* Amount Presets */}
      <Text style={[styles.label, { color: theme.textSecondary }]}>Choose Amount (PKR)</Text>
      <View style={styles.presetRow}>
        {PRESETS.map(p => (
          <TouchableOpacity key={p} onPress={() => setForm(f => ({ ...f, amount: String(p) }))}
            style={[styles.presetBtn, { borderColor: form.amount === String(p) ? theme.primary : theme.border, backgroundColor: form.amount === String(p) ? theme.primaryLight : theme.surface }]}>
            <Text style={[styles.presetText, { color: form.amount === String(p) ? theme.primary : theme.text }]}>{p}</Text>
          </TouchableOpacity>
        ))}
      </View>
      <Input label="Or enter custom amount (PKR)" placeholder="Enter amount" value={form.amount} onChangeText={v => setForm(f => ({ ...f, amount: v }))} keyboardType="numeric" />

      {/* Purpose */}
      <Text style={[styles.label, { color: theme.textSecondary }]}>Purpose</Text>
      <View style={styles.purposeList}>
        {PURPOSES.map(p => (
          <TouchableOpacity key={p} onPress={() => setForm(f => ({ ...f, purpose: p }))}
            style={[styles.purposeBtn, { borderColor: form.purpose === p ? theme.primary : theme.border, backgroundColor: form.purpose === p ? theme.primaryLight : theme.surface }]}>
            <Text style={[styles.purposeText, { color: form.purpose === p ? theme.primary : theme.text }]}>{p}</Text>
          </TouchableOpacity>
        ))}
      </View>

      <Input label="Message (optional)" placeholder="Leave a message for our team..." value={form.message} onChangeText={v => setForm(f => ({ ...f, message: v }))} multiline numberOfLines={2} />

      <TouchableOpacity onPress={() => setForm(f => ({ ...f, is_anonymous: !f.is_anonymous }))} style={styles.anonRow}>
        <View style={[styles.checkbox, { borderColor: theme.primary, backgroundColor: form.is_anonymous ? theme.primary : 'transparent' }]}>
          {form.is_anonymous && <Text style={styles.checkmark}>✓</Text>}
        </View>
        <Text style={[styles.anonText, { color: theme.text }]}>Donate anonymously</Text>
      </TouchableOpacity>

      <Button title={`❤️ Donate PKR ${form.amount || '0'}`} onPress={donate} loading={loading} size="lg" style={{ marginTop: 16 }} />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { padding: 20, paddingTop: 60, paddingBottom: 40 },
  successScreen: { flex: 1, justifyContent: 'center', alignItems: 'center', padding: 32 },
  successEmoji: { fontSize: 72, marginBottom: 16 },
  successTitle: { fontSize: 32, fontWeight: '900', marginBottom: 8 },
  successSubtitle: { fontSize: 15, textAlign: 'center', lineHeight: 22 },
  title: { fontSize: 24, fontWeight: '800', marginBottom: 6 },
  subtitle: { fontSize: 13, marginBottom: 20 },
  banner: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 14, marginBottom: 20 },
  bannerEmoji: { fontSize: 28 },
  bannerText: { flex: 1, fontSize: 13, lineHeight: 20, fontWeight: '500' },
  label: { fontSize: 13, fontWeight: '600', marginBottom: 10 },
  presetRow: { flexDirection: 'row', gap: 8, marginBottom: 16, flexWrap: 'wrap' },
  presetBtn: { flex: 1, minWidth: 56, paddingVertical: 12, borderRadius: 12, borderWidth: 1.5, alignItems: 'center' },
  presetText: { fontSize: 16, fontWeight: '700' },
  purposeList: { gap: 8, marginBottom: 16 },
  purposeBtn: { padding: 12, borderRadius: 12, borderWidth: 1.5 },
  purposeText: { fontSize: 14, fontWeight: '500' },
  anonRow: { flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 8 },
  checkbox: { width: 22, height: 22, borderRadius: 6, borderWidth: 2, alignItems: 'center', justifyContent: 'center' },
  checkmark: { color: '#fff', fontSize: 14, fontWeight: '900' },
  anonText: { fontSize: 14 },
});
