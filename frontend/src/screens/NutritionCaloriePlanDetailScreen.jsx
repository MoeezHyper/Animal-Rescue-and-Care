import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import Animated, { ZoomIn } from 'react-native-reanimated';
import { useTheme } from '../context/ThemeContext';
import { Screen, ScreenHeader, SectionTitle, Card, ListRow, Divider, Mascot, FadeInView } from '../ui';

/** Numbered step bubble for the formula walkthrough. */
function StepBubble({ n }) {
  const { theme, type } = useTheme();
  return (
    <View style={[styles.stepBubble, { backgroundColor: theme.primary }]}>
      <Text style={[type.smallStrong, { color: theme.onPrimary }]}>{n}</Text>
    </View>
  );
}

export default function NutritionCaloriePlanDetailScreen({ navigation, route }) {
  const { theme, type, space, radius, font } = useTheme();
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

  const sp = species?.toLowerCase();
  const speciesLabel = sp === 'cat' ? '🐱 Cat' : sp === 'dog' ? '🐶 Dog' : '🐾 Other';
  const strong = font.extrabold ? { fontFamily: font.extrabold } : { fontWeight: '800' };

  const valueText = (text, extra) => (
    <Text style={[type.bodyStrong, styles.value, { color: theme.text }, extra]} numberOfLines={2}>
      {text}{' '}
    </Text>
  );

  return (
    <Screen>
      <ScreenHeader
        title="Calorie Plan Details"
        emoji="🐾"
        tone="peach"
        subtitle={isGeneric ? (
          'Generic Tracker Mode Calculations'
        ) : (
          <>
            Calorie target breakdown for <Text style={[type.bodyStrong, { color: theme.text }]}>{petName}</Text>
          </>
        )}
      />

      {/* ── Daily Energy Requirement Banner ──────────────────────── */}
      <FadeInView>
        <View style={[styles.hero, { backgroundColor: theme.primaryLight, borderColor: theme.primarySoft, borderRadius: radius.xl }]}>
          <View style={styles.flex1}>
            <Text style={[type.overline, { color: theme.primary }]}>Daily energy requirement</Text>
            <Animated.Text entering={ZoomIn.delay(150).springify().damping(14)} style={[type.display, { color: theme.primary, marginTop: space.xs }]}>
              {dailyCalorieTarget}
            </Animated.Text>
            <Text style={[type.bodyStrong, { color: theme.primary }]}>kcal / day</Text>
          </View>
          <Mascot name="bowl" size={96} />
        </View>
      </FadeInView>

      {/* ── Pet & Breed Parameters Section ────────────────────────── */}
      <SectionTitle title="Calculated Parameters" emoji="📋" />
      <FadeInView index={1}>
        <Card padding={4} style={{ marginTop: 0 }}>
          <ListRow icon="paw" tone="mint" title="Species" right={valueText(speciesLabel)} />
          <Divider inset />
          <ListRow icon="ribbon-outline" tone="lavender" title="Breed" right={valueText(breedName || 'Generic Breed')} />
          <Divider inset />
          <ListRow icon="scale-outline" tone="sky" title="Weight Used" right={valueText(`${weightUsed.toFixed(1)} kg`)} />
          <Divider inset />
          <ListRow
            icon="information-circle-outline"
            tone="sky"
            title="Weight Source"
            subtitle={weightSource}
          />
          <Divider inset />
          <ListRow icon="speedometer-outline" tone="peach" title="Breed factor" right={valueText(`${breedFactor.toFixed(2)}x`)} />
          {lifeStage ? (
            <>
              <Divider inset />
              <ListRow
                icon="leaf-outline"
                tone="mint"
                title="Life stage"
                subtitle={`${lifeStage}${lifeStageAdjusted ? ` → ${factor.toFixed(2)}x` : ''}`}
              />
            </>
          ) : null}
          <Divider inset />
          <ListRow
            icon="calculator-outline"
            tone="butter"
            title="Formula Model"
            subtitle="70 × W⁰.⁷⁵ × Factor"
          />
        </Card>
      </FadeInView>

      {/* ── Scientific Breakdown ─────────────────────────────────── */}
      <SectionTitle title="How is this calculated?" emoji="🧪" />
      <FadeInView index={2}>
        <Card style={{ marginTop: 0 }}>
          <View style={styles.stepHeader}>
            <StepBubble n={1} />
            <Text style={[type.title, styles.flex1, { color: theme.text }]}>Step 1: Resting Energy Requirement (RER)</Text>
          </View>
          <Text style={[type.small, styles.stepBody, { color: theme.textSecondary }]}>
            RER represents the baseline energy consumption needed to sustain life at rest (functions like breathing, digestion, and heat regulation).
          </Text>
          <View style={[styles.formulaBox, { backgroundColor: theme.surfaceAlt, borderRadius: radius.md }]}>
            <Text style={[type.smallStrong, { color: theme.text }]}>
              RER = 70 × (Weight)⁰.⁷⁵{' '}
            </Text>
            <Text style={[type.title, { color: theme.primary, marginTop: space.xs, textAlign: 'center' }]}>
              70 × ({weightUsed.toFixed(1)})⁰.⁷⁵ = {Math.round(rerVal)} kcal/day{' '}
            </Text>
          </View>

          <View style={styles.connector}>
            <Ionicons name="arrow-down" size={16} color={theme.textMuted} />
          </View>

          <View style={styles.stepHeader}>
            <StepBubble n={2} />
            <Text style={[type.title, styles.flex1, { color: theme.text }]}>Step 2: Maintenance Energy Requirement (MER)</Text>
          </View>
          <Text style={[type.small, styles.stepBody, { color: theme.textSecondary }]}>
            MER adjusts the baseline RER using biological factors, breed characteristics, and active metabolic needs.
            {lifeStageAdjusted ? ' Growing puppies/kittens need more energy and senior dogs less, so the life-stage factor replaces the breed factor here.' : ''}
          </Text>
          <View style={[styles.formulaBox, { backgroundColor: theme.surfaceAlt, borderRadius: radius.md }]}>
            <Text style={[type.smallStrong, { color: theme.text }]}>
              MER = RER × {lifeStageAdjusted ? 'Life-stage Factor' : 'Breed Factor'}{' '}
            </Text>
            <Text style={[type.title, { color: theme.primary, marginTop: space.xs, textAlign: 'center' }]}>
              {Math.round(rerVal)} kcal × {factor.toFixed(2)} = {Math.round(merVal)} kcal/day{' '}
            </Text>
          </View>

          <View style={[styles.noteBox, { backgroundColor: theme.primaryLight, borderRadius: radius.md }]}>
            <Ionicons name="checkmark-circle" size={18} color={theme.primary} />
            <Text style={[type.smallStrong, { color: theme.primary }]}>
              Target Rounded to: <Text style={strong}>{dailyCalorieTarget} kcal/day</Text>{' '}
            </Text>
          </View>
        </Card>
      </FadeInView>

      <Text style={[type.caption, styles.footnote, { color: theme.textMuted }]}>
        Estimates follow WSAVA / NRC guidelines. Your vet knows your pet best — check in before big diet changes.
      </Text>
    </Screen>
  );
}

const styles = StyleSheet.create({
  flex1: { flex: 1 },
  hero: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 20, borderWidth: 1 },
  value: { maxWidth: '55%', textAlign: 'right' },
  stepHeader: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  stepBubble: { width: 26, height: 26, borderRadius: 13, alignItems: 'center', justifyContent: 'center' },
  stepBody: { marginTop: 6, marginBottom: 10 },
  formulaBox: { padding: 12, alignItems: 'center' },
  connector: { alignItems: 'center', marginVertical: 10 },
  noteBox: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, marginTop: 16, padding: 12 },
  footnote: { textAlign: 'center', marginTop: 16, paddingHorizontal: 12 },
});
