import React from 'react';
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  TouchableOpacity,
  SafeAreaView,
} from 'react-native';
import { useTheme } from '../context/ThemeContext';
import { Card } from '../components/Card';

export default function NutritionCaloriePlanDetailScreen({ navigation, route }) {
  const { theme } = useTheme();
  const {
    petName = '',
    species = '',
    breedName = '',
    avgWeight = 0,
    weight_kg = null,
    factor: factorParam = 1.0,
    breedFactor: breedFactorParam,
    lifeStage = '',
    weightUsed: weightUsedParam,
    dailyCalorieTarget = 0,
    isGeneric = false,
  } = route.params || {};

  const toPositive = (v) => {
    const n = parseFloat(v);
    return Number.isFinite(n) && n > 0 ? n : null;
  };

  // Determine weight used and its source (prefer the exact value the tracker used)
  const profileWeight = toPositive(weight_kg);
  const weightUsed = toPositive(weightUsedParam) ?? profileWeight ?? toPositive(avgWeight) ?? 0;
  const weightSource = profileWeight && weightUsed === profileWeight
    ? `Profile Weight (${profileWeight} kg)`
    : `Breed Average Weight (${toPositive(avgWeight) ?? '—'} kg)`;

  const factor = toPositive(factorParam) ?? 1.0;
  const breedFactor = toPositive(breedFactorParam) ?? factor;
  const lifeStageAdjusted = Math.abs(breedFactor - factor) > 1e-9;

  // Math breakdown — RER = 70 × kg^0.75, MER = RER × factor (kcal/day)
  const rerVal = weightUsed > 0 ? 70 * Math.pow(weightUsed, 0.75) : 0;
  const merVal = rerVal * factor;

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: theme.background }}>
      <ScrollView
        contentContainerStyle={styles.container}
        showsVerticalScrollIndicator={false}
      >
        {/* Back button */}
        <TouchableOpacity onPress={() => navigation.goBack()}>
          <Text style={[styles.back, { color: theme.primary }]}>← Back</Text>
        </TouchableOpacity>

        {/* Header */}
        <Text style={[styles.title, { color: theme.text }]}>🐾 Calorie Plan Details</Text>
        <Text style={[styles.subtitle, { color: theme.textSecondary }]}>
          {isGeneric ? (
            'Generic Tracker Mode Calculations'
          ) : (
            <>
              Calorie target breakdown for <Text style={{ fontWeight: '700', color: theme.text }}>{petName}</Text>
            </>
          )}
        </Text>

        {/* ── Daily Energy Requirement Banner ──────────────────────── */}
        <Card style={[styles.resultCard, { borderColor: theme.primary, borderWidth: 2 }]}>
          <View style={[styles.premiumTargetBanner, { backgroundColor: theme.primaryLight, borderColor: theme.primary + '30' }]}>
            <Text style={[styles.premiumTargetLabel, { color: theme.primary }]}>DAILY ENERGY REQUIREMENT</Text>
            <Text style={[styles.premiumTargetVal, { color: theme.primary }]}>
              {dailyCalorieTarget}{' '}
              <Text style={{ fontSize: 16, fontWeight: '600' }}>kcal / day</Text>
            </Text>
          </View>
        </Card>

        {/* ── Pet & Breed Parameters Section ────────────────────────── */}
        <Text style={[styles.sectionTitle, { color: theme.text }]}>Calculated Parameters</Text>
        <Card style={styles.planCard}>
          <View style={styles.planInfoContainer}>
            <View style={[styles.planInfoRow, { borderBottomColor: theme.border, borderBottomWidth: 1, paddingBottom: 10 }]}>
              <Text style={[styles.planInfoLabel, { color: theme.textSecondary }]}>Species</Text>
              <Text style={[styles.planInfoValue, { color: theme.text }]}>
                {species?.toLowerCase() === 'cat' ? '🐱 Cat' : species?.toLowerCase() === 'dog' ? '🐶 Dog' : '🐾 Other'}
              </Text>
            </View>

            <View style={[styles.planInfoRow, { borderBottomColor: theme.border, borderBottomWidth: 1, paddingVertical: 10 }]}>
              <Text style={[styles.planInfoLabel, { color: theme.textSecondary }]}>Breed</Text>
              <Text style={[styles.planInfoValue, { color: theme.text, fontWeight: '700' }]}>
                {breedName || 'Generic Breed'}
              </Text>
            </View>

            <View style={[styles.planInfoRow, { borderBottomColor: theme.border, borderBottomWidth: 1, paddingVertical: 10 }]}>
              <Text style={[styles.planInfoLabel, { color: theme.textSecondary }]}>Weight Used</Text>
              <Text style={[styles.planInfoValue, { color: theme.text }]}>
                {weightUsed.toFixed(1)} kg
              </Text>
            </View>

            <View style={[styles.planInfoRow, { borderBottomColor: theme.border, borderBottomWidth: 1, paddingVertical: 10 }]}>
              <Text style={[styles.planInfoLabel, { color: theme.textSecondary }]}>Weight Source</Text>
              <Text style={[styles.planInfoValue, { color: theme.text, fontSize: 12 }]}>
                {weightSource}
              </Text>
            </View>

            <View style={[styles.planInfoRow, { borderBottomColor: theme.border, borderBottomWidth: 1, paddingVertical: 10 }]}>
              <Text style={[styles.planInfoLabel, { color: theme.textSecondary }]}>Breed factor</Text>
              <Text style={[styles.planInfoValue, { color: theme.text }]}>
                {breedFactor.toFixed(2)}x
              </Text>
            </View>

            {lifeStage ? (
              <View style={[styles.planInfoRow, { borderBottomColor: theme.border, borderBottomWidth: 1, paddingVertical: 10 }]}>
                <Text style={[styles.planInfoLabel, { color: theme.textSecondary }]}>Life stage</Text>
                <Text style={[styles.planInfoValue, { color: theme.text, fontSize: 12 }]}>
                  {lifeStage}{lifeStageAdjusted ? ` → ${factor.toFixed(2)}x` : ''}
                </Text>
              </View>
            ) : null}

            <View style={[styles.planInfoRow, { paddingTop: 10 }]}>
              <Text style={[styles.planInfoLabel, { color: theme.textSecondary }]}>Formula Model</Text>
              <Text style={[styles.planInfoValue, { color: theme.textSecondary, fontSize: 11, fontStyle: 'italic' }]}>
                70 × W⁰.⁷⁵ × Factor
              </Text>
            </View>
          </View>
        </Card>

        {/* ── Scientific Breakdown ─────────────────────────────────── */}
        <Text style={[styles.sectionTitle, { color: theme.text }]}>How is this calculated?</Text>
        <Card style={styles.formulaCard}>
          <Text style={[styles.cardHeading, { color: theme.text }]}>Step 1: Resting Energy Requirement (RER)</Text>
          <Text style={[styles.cardDescription, { color: theme.textSecondary }]}>
            RER represents the baseline energy consumption needed to sustain life at rest (functions like breathing, digestion, and heat regulation).
          </Text>
          <View style={[styles.formulaBox, { backgroundColor: theme.card, borderColor: theme.border }]}>
            <Text style={[styles.formulaText, { color: theme.text }]}>
              RER = 70 × (Weight)⁰.⁷⁵
            </Text>
            <Text style={[styles.formulaCalcText, { color: theme.primary }]}>
              70 × ({weightUsed.toFixed(1)})⁰.⁷⁵ = {Math.round(rerVal)} kcal/day
            </Text>
          </View>

          <Text style={[styles.cardHeading, { color: theme.text, marginTop: 20 }]}>Step 2: Maintenance Energy Requirement (MER)</Text>
          <Text style={[styles.cardDescription, { color: theme.textSecondary }]}>
            MER adjusts the baseline RER using biological factors, breed characteristics, and active metabolic needs.
            {lifeStageAdjusted ? ' Growing puppies/kittens need more energy and senior dogs less, so the life-stage factor replaces the breed factor here.' : ''}
          </Text>
          <View style={[styles.formulaBox, { backgroundColor: theme.card, borderColor: theme.border }]}>
            <Text style={[styles.formulaText, { color: theme.text }]}>
              MER = RER × {lifeStageAdjusted ? 'Life-stage Factor' : 'Breed Factor'}
            </Text>
            <Text style={[styles.formulaCalcText, { color: theme.primary }]}>
              {Math.round(rerVal)} kcal × {factor.toFixed(2)} = {Math.round(merVal)} kcal/day
            </Text>
          </View>

          <View style={[styles.noteBox, { backgroundColor: theme.primaryLight, borderColor: theme.primary + '20' }]}>
            <Text style={[styles.noteText, { color: theme.primary }]}>
              Target Rounded to: <Text style={{ fontWeight: '800' }}>{dailyCalorieTarget} kcal/day</Text>
            </Text>
          </View>
        </Card>

        <View style={{ height: 40 }} />
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { padding: 20, paddingTop: 56, paddingBottom: 40 },
  back: { fontSize: 15, fontWeight: '600', marginBottom: 14 },
  title: { fontSize: 22, fontWeight: '800', marginBottom: 4 },
  subtitle: { fontSize: 13, marginBottom: 20 },

  resultCard: {
    padding: 8,
    marginBottom: 20,
  },
  premiumTargetBanner: {
    borderRadius: 14,
    padding: 20,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  premiumTargetLabel: {
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 0.5,
    marginBottom: 6,
  },
  premiumTargetVal: {
    fontSize: 34,
    fontWeight: '900',
  },

  sectionTitle: {
    fontSize: 16,
    fontWeight: '700',
    marginBottom: 12,
    marginTop: 8,
  },
  planCard: {
    padding: 16,
    marginBottom: 20,
  },
  planInfoContainer: {
    gap: 4,
  },
  planInfoRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  planInfoLabel: {
    fontSize: 13,
    fontWeight: '600',
  },
  planInfoValue: {
    fontSize: 14,
    fontWeight: '700',
  },

  formulaCard: {
    padding: 18,
    marginBottom: 20,
  },
  cardHeading: {
    fontSize: 14,
    fontWeight: '700',
    marginBottom: 6,
  },
  cardDescription: {
    fontSize: 12,
    lineHeight: 18,
    marginBottom: 10,
  },
  formulaBox: {
    borderRadius: 10,
    borderWidth: 1,
    padding: 12,
    alignItems: 'center',
    marginBottom: 8,
  },
  formulaText: {
    fontSize: 13,
    fontWeight: '700',
    fontFamily: 'System',
    marginBottom: 4,
  },
  formulaCalcText: {
    fontSize: 15,
    fontWeight: '800',
  },
  noteBox: {
    marginTop: 16,
    borderRadius: 8,
    borderWidth: 1,
    padding: 12,
    alignItems: 'center',
  },
  noteText: {
    fontSize: 13,
    fontWeight: '600',
  },
});
