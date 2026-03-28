import React, { useState, useEffect } from 'react';
import { View, Text, StyleSheet, ScrollView, TextInput, TouchableOpacity, Alert, ActivityIndicator } from 'react-native';
import { useTheme } from '../context/ThemeContext';
import { nutritionApi } from '../api/index';
import { Card } from '../components/Card';
import { Button } from '../components/Button';
import { Input } from '../components/Input';

export default function NutritionTrackingScreen({ navigation }) {
  const { theme } = useTheme();
  const [petId, setPetId] = useState('');
  const [searchQ, setSearchQ] = useState('');
  const [foods, setFoods] = useState([]);
  const [logs, setLogs] = useState([]);
  const [summary, setSummary] = useState({});
  const [loading, setLoading] = useState(false);
  const [form, setForm] = useState({ food_item: '', quantity_grams: '', calories: '', notes: '' });

  useEffect(() => { searchFoods(''); }, []);

  const searchFoods = async (q) => {
    try {
      const res = await nutritionApi.searchFood(q);
      setFoods(res.data.foods || []);
    } catch (e) {}
  };

  const loadPetData = async () => {
    if (!petId) return Alert.alert('Error', 'Enter a Pet ID first');
    setLoading(true);
    try {
      const [logsRes, summaryRes] = await Promise.all([nutritionApi.getLogs(petId), nutritionApi.getSummary(petId)]);
      setLogs(logsRes.data.logs || []);
      setSummary(summaryRes.data.summary || {});
    } catch (e) {} finally { setLoading(false); }
  };

  const addLog = async () => {
    if (!petId || !form.food_item) return Alert.alert('Missing Info', 'Pet ID and food item required.');
    setLoading(true);
    try {
      await nutritionApi.addLog({ pet_id: petId, log_date: new Date().toISOString().split('T')[0], ...form });
      Alert.alert('✅ Logged!', 'Food intake recorded.');
      setForm({ food_item: '', quantity_grams: '', calories: '', notes: '' });
      loadPetData();
    } catch (err) { Alert.alert('Error', err.message); }
    finally { setLoading(false); }
  };

  const selectFood = (food) => {
    setForm(f => ({
      ...f,
      food_item: food.name,
      calories: String(food.calories_per_100g),
    }));
    setSearchQ(food.name);
  };

  const totalCaloriesToday = Object.values(summary).reduce((a, b) => a + b, 0);

  return (
    <ScrollView style={{ flex: 1, backgroundColor: theme.background }} contentContainerStyle={styles.container}>
      <TouchableOpacity onPress={() => navigation.goBack()}><Text style={[styles.back, { color: theme.primary }]}>← Back</Text></TouchableOpacity>
      <Text style={[styles.title, { color: theme.text }]}>🥗 Nutrition Tracking</Text>

      <Input label="Pet ID" placeholder="Enter your pet's ID" value={petId} onChangeText={setPetId} />
      <Button title="Load Pet Data" onPress={loadPetData} variant="secondary" style={{ marginBottom: 16 }} />

      {/* Calorie Summary Card */}
      {Object.keys(summary).length > 0 && (
        <Card style={[styles.summaryCard, { borderColor: theme.primary }]}>
          <Text style={[styles.summaryTitle, { color: theme.text }]}>📊 Last 7 Days Calories</Text>
          {Object.entries(summary).map(([date, cal]) => (
            <View key={date} style={styles.calRow}>
              <Text style={[styles.calDate, { color: theme.textSecondary }]}>{date}</Text>
              <View style={[styles.calTrack, { backgroundColor: theme.border }]}>
                <View style={[styles.calFill, { width: `${Math.min((cal / 2000) * 100, 100)}%`, backgroundColor: theme.primary }]} />
              </View>
              <Text style={[styles.calNum, { color: theme.text }]}>{cal.toFixed(0)} kcal</Text>
            </View>
          ))}
        </Card>
      )}

      {/* Food Search */}
      <Text style={[styles.sectionTitle, { color: theme.text }]}>🔍 Search Food Database</Text>
      <Input placeholder="Search e.g. chicken, rice..." value={searchQ} onChangeText={q => { setSearchQ(q); searchFoods(q); }} />
      <View style={styles.foodGrid}>
        {foods.slice(0, 6).map((f, i) => (
          <TouchableOpacity key={i} onPress={() => selectFood(f)}
            style={[styles.foodChip, { backgroundColor: theme.primaryLight, borderColor: theme.primary }]}>
            <Text style={[styles.foodChipText, { color: theme.primary }]}>{f.name.split(' ').slice(0, 3).join(' ')}</Text>
            <Text style={[styles.foodCalText, { color: theme.textSecondary }]}>{f.calories_per_100g} kcal/100g</Text>
          </TouchableOpacity>
        ))}
      </View>

      {/* Log Entry Form */}
      <Text style={[styles.sectionTitle, { color: theme.text }]}>Add Food Intake</Text>
      <Card>
        <Input label="Food Item" placeholder="e.g. Chicken breast" value={form.food_item} onChangeText={v => setForm(f => ({ ...f, food_item: v }))} />
        <Input label="Quantity (grams)" placeholder="e.g. 150" value={form.quantity_grams} onChangeText={v => setForm(f => ({ ...f, quantity_grams: v }))} keyboardType="numeric" />
        <Input label="Calories" placeholder="Auto-calculated" value={form.calories} onChangeText={v => setForm(f => ({ ...f, calories: v }))} keyboardType="numeric" />
        <Input label="Notes" placeholder="Optional notes" value={form.notes} onChangeText={v => setForm(f => ({ ...f, notes: v }))} />
        <Button title="✅ Log Food" onPress={addLog} loading={loading} />
      </Card>

      {/* Logs List */}
      {logs.length > 0 && (
        <>
          <Text style={[styles.sectionTitle, { color: theme.text }]}>Recent Logs</Text>
          {logs.slice(0, 6).map(l => (
            <Card key={l.id} style={styles.logCard}>
              <Text style={[styles.logDate, { color: theme.textSecondary }]}>{l.log_date}</Text>
              <Text style={[styles.logFood, { color: theme.text }]}>{l.food_item}</Text>
              <Text style={[styles.logCal, { color: theme.primary }]}>{l.quantity_grams}g · {l.calories} kcal</Text>
            </Card>
          ))}
        </>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { padding: 20, paddingTop: 60, paddingBottom: 40 },
  back: { fontSize: 15, fontWeight: '600', marginBottom: 12 },
  title: { fontSize: 24, fontWeight: '800', marginBottom: 20 },
  summaryCard: { borderWidth: 2, marginBottom: 20 },
  summaryTitle: { fontSize: 15, fontWeight: '700', marginBottom: 12 },
  calRow: { flexDirection: 'row', alignItems: 'center', marginBottom: 8, gap: 8 },
  calDate: { width: 80, fontSize: 11 },
  calTrack: { flex: 1, height: 8, borderRadius: 4, overflow: 'hidden' },
  calFill: { height: '100%', borderRadius: 4 },
  calNum: { width: 70, fontSize: 11, textAlign: 'right' },
  sectionTitle: { fontSize: 16, fontWeight: '700', marginBottom: 12, marginTop: 8 },
  foodGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 16 },
  foodChip: { paddingHorizontal: 12, paddingVertical: 8, borderRadius: 10, borderWidth: 1 },
  foodChipText: { fontSize: 12, fontWeight: '600' },
  foodCalText: { fontSize: 10, marginTop: 2 },
  logCard: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 },
  logDate: { fontSize: 11 },
  logFood: { flex: 1, fontSize: 14, fontWeight: '600', marginHorizontal: 10 },
  logCal: { fontSize: 12, fontWeight: '600' },
});
