import React, { useState, useEffect, useLayoutEffect, useCallback, useRef } from 'react';
import { View, Text, StyleSheet, ScrollView, Alert, InteractionManager } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import Svg, { Circle } from 'react-native-svg';
import Animated, {
  FadeIn,
  useAnimatedProps,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withTiming,
} from 'react-native-reanimated';
import { useTheme } from '../context/ThemeContext';
import { nutritionApi, petApi } from '../api/index';
import { getErrorMessage } from '../api/axiosClient';
import { useFocusEffect } from '@react-navigation/native';
import {
  Screen,
  ScreenHeader,
  SectionTitle,
  Card,
  Button,
  Input,
  Chip,
  Badge,
  IconButton,
  Divider,
  EmptyState,
  ErrorState,
  PawLoader,
  PawSpinner,
  FullScreenLoader,
  FadeInView,
  AnimatedListItem,
  AnimatedPressable,
  usePressScale,
  useEntranceAllowed,
  enteringFor,
  enter,
  exitFade,
  fadeIn,
  layoutMove,
  timingConfig,
  SuccessBurst,
  ProgressBar,
  hexToRgba,
  PetFace,
  useToast,
  FitText,
} from '../ui';
import { possessive } from './ai/checks';
import {
  getCachedLogs,
  setCachedLogs,
  invalidateCache,
} from '../utils/nutritionCache';
import { getCachedPets, setCachedPets } from '../utils/petHealthCache';

const BREEDS = [
  { id: 'cat_bengal', name: 'Bengal Cat', type: 'cat', avgWeight: 5.0, factor: 1.4 },
  { id: 'cat_burmese', name: 'Burmese Cat', type: 'cat', avgWeight: 4.5, factor: 1.2 },
  { id: 'cat_dragon_li', name: 'Dragon Li Cat', type: 'cat', avgWeight: 4.5, factor: 1.2 },
  { id: 'cat_khao_manee', name: 'Khao Manee Cat', type: 'cat', avgWeight: 4.0, factor: 1.2 },
  { id: 'cat_persian', name: 'Persian Cat', type: 'cat', avgWeight: 4.5, factor: 1.0 },
  { id: 'cat_russian_blue', name: 'Russian Blue Cat', type: 'cat', avgWeight: 4.5, factor: 1.2 },
  { id: 'cat_scottish_fold', name: 'Scottish Fold Cat', type: 'cat', avgWeight: 4.0, factor: 1.2 },
  { id: 'cat_siamese', name: 'Siamese Cat', type: 'cat', avgWeight: 4.0, factor: 1.4 },
  { id: 'cat_singapura', name: 'Singapura Cat', type: 'cat', avgWeight: 3.0, factor: 1.2 },
  { id: 'korat-cat', name: 'Korat Cat', type: 'cat', avgWeight: 4.0, factor: 1.2 },
  { id: 'dog_beagle', name: 'Beagle', type: 'dog', avgWeight: 11.0, factor: 1.6 },
  { id: 'dog_chihuahua', name: 'Chihuahua', type: 'dog', avgWeight: 2.5, factor: 1.8 },
  { id: 'dog_german_shepherd', name: 'German Shepherd', type: 'dog', avgWeight: 35.0, factor: 1.6 },
  { id: 'dog_labrador_retriever', name: 'Labrador Retriever', type: 'dog', avgWeight: 32.0, factor: 1.4 },
  { id: 'dog_phu_quoc_ridgeback', name: 'Phu Quoc Ridgeback', type: 'dog', avgWeight: 18.0, factor: 1.8 },
  { id: 'dog_pomeranian', name: 'Pomeranian', type: 'dog', avgWeight: 2.5, factor: 1.6 },
  { id: 'dog_pug', name: 'Pug', type: 'dog', avgWeight: 8.0, factor: 1.4 },
  { id: 'dog_rottweiler', name: 'Rottweiler', type: 'dog', avgWeight: 45.0, factor: 1.6 },
  { id: 'dog_sheltie', name: 'Shetland Sheepdog', type: 'dog', avgWeight: 9.0, factor: 1.8 },
  { id: 'dog_shiba', name: 'Shiba Inu', type: 'dog', avgWeight: 10.0, factor: 1.6 },
  { id: 'dog_shih_tzu', name: 'Shih Tzu', type: 'dog', avgWeight: 6.0, factor: 1.6 },
  { id: 'dog_thai_bangkaew', name: 'Thai Bangkaew', type: 'dog', avgWeight: 18.0, factor: 1.8 },
  { id: 'siberian-husky', name: 'Siberian Husky', type: 'dog', avgWeight: 22.0, factor: 2.0 },
];

const findMatchingBreed = (breedName, species) => {
  if (!breedName || !species) return null;
  const cleanInput = breedName.toLowerCase().replace(/\s*(cat|dog)\s*/g, '').trim();
  return BREEDS.find(b => {
    const cleanBreed = b.name.toLowerCase().replace(/\s*(cat|dog)\s*/g, '').trim();
    return cleanBreed === cleanInput && b.type === species.toLowerCase();
  });
};

// Per-100 g values: kcal + macros in grams (kept in sync with the backend FOOD_DB where they overlap).
const CAT_FOODS = [
  { name: '🐟 Tuna in Water', caloriesPer100g: 116, protein: 26, fat: 0.8, carbs: 0 },
  { name: '🍗 Cooked Chicken Breast', caloriesPer100g: 165, protein: 31, fat: 3.6, carbs: 0 },
  { name: '🟫 Dry Cat Kibble', caloriesPer100g: 380, protein: 32, fat: 14, carbs: 35 },
  { name: '🥫 Wet Cat Food', caloriesPer100g: 90, protein: 10, fat: 5, carbs: 3 },
  { name: '🐟 Salmon Treat', caloriesPer100g: 208, protein: 20, fat: 13, carbs: 0 },
  { name: '⚙️ Custom Food...', caloriesPer100g: 0 }
];

const DOG_FOODS = [
  { name: '🥩 Cooked Beef', caloriesPer100g: 250, protein: 26, fat: 15, carbs: 0 },
  { name: '🍗 Cooked Chicken Breast', caloriesPer100g: 165, protein: 31, fat: 3.6, carbs: 0 },
  { name: '🟫 Dry Dog Kibble', caloriesPer100g: 350, protein: 25, fat: 12, carbs: 40 },
  { name: '🥫 Wet Dog Food', caloriesPer100g: 85, protein: 8, fat: 5, carbs: 4 },
  { name: '🍠 Sweet Potato Mash', caloriesPer100g: 86, protein: 1.6, fat: 0.1, carbs: 20 },
  { name: '⚙️ Custom Food...', caloriesPer100g: 0 }
];

const GENERIC_FOODS = [
  { name: '🟫 Dry Kibble', caloriesPer100g: 360, protein: 28, fat: 13, carbs: 38 },
  { name: '🥫 Wet Canned Food', caloriesPer100g: 88, protein: 9, fat: 5, carbs: 3.5 },
  { name: '🍗 Cooked Chicken', caloriesPer100g: 165, protein: 31, fat: 3.6, carbs: 0 },
  { name: '🥩 Cooked Meat', caloriesPer100g: 240, protein: 26, fat: 15, carbs: 0 },
  { name: '⚙️ Custom Food...', caloriesPer100g: 0 }
];

const EMOJI_RE = /[-]|\uD83C[\uDC00-\uDFFF]|\uD83D[\uDC00-\uDFFF]|[‑-⛿]|\uD83E[\uDD10-\uDDFF]|️/g;
const stripEmoji = (name) => (name || '').replace(EMOJI_RE, '').trim();

// Client-only virtual pet - its id must never be sent to the backend.
// Shown as "Calculator". Old builds stored a real pet row called
// "Generic Tracker", so lists still filter that legacy name out.
const GENERIC_PET_ID = 'generic';
const LEGACY_GENERIC_NAME = 'Generic Tracker';
const makeGenericPet = () => ({ id: GENERIC_PET_ID, name: 'Calculator', species: 'Other' });
const isRealPetRow = (p) => p && p.id !== GENERIC_PET_ID && p.name !== LEGACY_GENERIC_NAME;
const isCatOrDogPet = (p) => ['cat', 'dog'].includes((p?.species || '').toLowerCase());
const EMPTY_FORM = { food_item: '', quantity_grams: '', calories: '', notes: '' };

/** YYYY-MM-DD in the device's local timezone (toISOString() would give the UTC date). */
const toLocalDateStr = (d = new Date()) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** Local date for a meal day choice: 'today' or 'yesterday', worked out now. */
const mealDayDateStr = (day) => {
  const d = new Date();
  if (day === 'yesterday') d.setDate(d.getDate() - 1);
  return toLocalDateStr(d);
};

/** Lenient number parse: accepts "1,5", trims spaces; NaN for empty/garbage. */
const parseNum = (v) => {
  if (v === null || v === undefined) return NaN;
  const n = parseFloat(String(v).replace(',', '.').trim());
  return Number.isFinite(n) ? n : NaN;
};

const round1 = (n) => Math.round(n * 10) / 10;

/** Positive weight from the pet profile, or null when missing/invalid. */
const getProfileWeight = (pet) => {
  const w = parseNum(pet?.weight_kg);
  return w > 0 && w < 200 ? w : null;
};

/**
 * Life-stage adjustment of the maintenance factor (WSAVA / NRC guidelines):
 *   Dog: puppy < 4 months → 3.0, puppy 4–12 months → 2.0, senior (8+ y) → at most 1.4
 *   Cat: kitten < 1 year → 2.5
 * Adults keep their breed factor.
 */
const getLifeStage = (species, ageYears) => {
  const age = parseNum(ageYears);
  const s = (species || '').toLowerCase();
  if (!Number.isFinite(age) || age < 0) return { label: 'Adult (age not set)', apply: (f) => f };
  if (s === 'dog') {
    if (age < 1 / 3) return { label: 'Puppy (< 4 months)', apply: () => 3.0 };
    if (age < 1) return { label: 'Puppy (4–12 months)', apply: () => 2.0 };
    if (age >= 8) return { label: 'Senior (8+ years)', apply: (f) => Math.min(f, 1.4) };
  } else if (s === 'cat') {
    if (age < 1) return { label: 'Kitten (< 1 year)', apply: () => 2.5 };
  }
  return { label: 'Adult', apply: (f) => f };
};

/** Daily energy requirement in kcal/day: RER = 70 × kg^0.75, MER = RER × factor. */
const calcDailyTarget = (weightKg, factor) => {
  if (!(weightKg > 0) || !(factor > 0)) return 0;
  return Math.round(70 * Math.pow(weightKg, 0.75) * factor);
};

/** Sum calories per log_date. Skips null/invalid calories instead of producing NaN. */
const groupCaloriesByDate = (logs) =>
  logs.reduce((acc, l) => {
    const cal = parseNum(l.calories);
    if (l.log_date && Number.isFinite(cal)) acc[l.log_date] = (acc[l.log_date] || 0) + cal;
    return acc;
  }, {});

// ── Presentation helpers (display only - no effect on any calculation) ──────

const ALL_FOODS = [...CAT_FOODS, ...DOG_FOODS, ...GENERIC_FOODS];

/** Leading emoji + plain label of a food-list entry. The brown square reads oddly, so kibble gets a bowl. */
const splitFoodName = (name) => {
  const label = stripEmoji(name);
  const emoji = (name || '').replace(label, '').trim();
  return { label, emoji: emoji === '🟫' ? '🥣' : emoji };
};

/** A cute emoji for any logged food name (exact list match first, then keywords). */
const foodEmojiFor = (foodName) => {
  const n = (foodName || '').toLowerCase().trim();
  const exact = ALL_FOODS.find(f => f.caloriesPer100g > 0 && stripEmoji(f.name).toLowerCase() === n);
  if (exact) return splitFoodName(exact.name).emoji || '🍽️';
  if (/tuna|salmon|fish|sardine|shrimp/.test(n)) return '🐟';
  if (/chicken|turkey|duck/.test(n)) return '🍗';
  if (/beef|meat|lamb|mutton|liver/.test(n)) return '🥩';
  if (/kibble|dry|biscuit/.test(n)) return '🥣';
  if (/wet|can/.test(n)) return '🥫';
  if (/potato|pumpkin|carrot|veg/.test(n)) return '🍠';
  if (/egg/.test(n)) return '🥚';
  if (/milk|yogurt|cheese/.test(n)) return '🥛';
  if (/treat|bone|chew/.test(n)) return '🦴';
  return '🍽️';
};

const DAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const parseYmd = (s) => {
  const [y, m, d] = String(s || '').split('-').map(Number);
  return y && m && d ? new Date(y, m - 1, d) : null;
};

const weekdayShort = (ymd) => {
  const d = parseYmd(ymd);
  return d ? DAY_SHORT[d.getDay()] : '';
};

/** "Today", "Yesterday" or "Mon, 3 Dec" (year added when it isn't this year). */
const prettyDate = (ymd) => {
  const d = parseYmd(ymd);
  if (!d) return ymd || '';
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const diff = Math.round((today - d) / (1000 * 60 * 60 * 24));
  if (diff === 0) return 'Today';
  if (diff === 1) return 'Yesterday';
  const year = d.getFullYear() !== today.getFullYear() ? ` ${d.getFullYear()}` : '';
  return `${DAY_SHORT[d.getDay()]}, ${d.getDate()} ${MONTH_SHORT[d.getMonth()]}${year}`;
};

/** "12 to 18 Dec", or "29 Nov to 5 Dec" when the week spans two months. */
const weekRangeLabel = (startYmd, endYmd) => {
  const a = parseYmd(startYmd);
  const b = parseYmd(endYmd);
  if (!a || !b) return '';
  const from = a.getMonth() === b.getMonth() ? `${a.getDate()}` : `${a.getDate()} ${MONTH_SHORT[a.getMonth()]}`;
  return `${from} to ${b.getDate()} ${MONTH_SHORT[b.getMonth()]}`;
};

/** "a cat", "a Beagle": the plan's fallback breeds read as the plain species. */
const breedPhrase = (breed) => {
  if (!breed) return 'this breed';
  if (breed.id === 'generic_cat') return 'cat';
  if (breed.id === 'generic_dog') return 'dog';
  return breed.name;
};

// Banner look per feedback/insight status
const TONE_FOR_STATUS = { under: 'butter', over: 'rose', good: 'mint', ok: 'mint' };
const ICON_FOR_STATUS = { under: 'trending-down', over: 'trending-up', good: 'checkmark-circle', ok: 'checkmark-circle' };

const AnimatedCircle = Animated.createAnimatedComponent(Circle);
const clamp01 = (n) => Math.max(0, Math.min(1, Number(n) || 0));

/** Donut ring that sweeps to `value` (0..1); `ghost` draws a softer arc behind it (e.g. the meal being planned). */
function CalorieRing({ size = 128, stroke = 13, value = 0, ghost = 0, color, ghostColor, trackColor, children }) {
  const r = (size - stroke) / 2;
  const circumference = 2 * Math.PI * r;
  const progress = useSharedValue(0);
  const ghostProgress = useSharedValue(0);
  const v = clamp01(value);
  const g = clamp01(ghost);

  useEffect(() => {
    progress.value = withTiming(v, timingConfig(500));
  }, [v, progress]);
  useEffect(() => {
    ghostProgress.value = withTiming(g, timingConfig(400));
  }, [g, ghostProgress]);

  const arcProps = useAnimatedProps(() => ({
    strokeDashoffset: circumference * (1 - progress.value),
    strokeOpacity: progress.value > 0.004 ? 1 : 0,
  }));
  const ghostProps = useAnimatedProps(() => ({
    strokeDashoffset: circumference * (1 - ghostProgress.value),
    strokeOpacity: ghostProgress.value > 0.004 ? 1 : 0,
  }));

  const c = size / 2;
  return (
    <View style={{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }}>
      <Svg width={size} height={size} style={[StyleSheet.absoluteFill, { transform: [{ rotate: '-90deg' }] }]}>
        <Circle cx={c} cy={c} r={r} stroke={trackColor} strokeWidth={stroke} fill="none" />
        <AnimatedCircle
          cx={c}
          cy={c}
          r={r}
          stroke={ghostColor}
          strokeWidth={stroke}
          fill="none"
          strokeLinecap="round"
          strokeDasharray={`${circumference} ${circumference}`}
          animatedProps={ghostProps}
        />
        <AnimatedCircle
          cx={c}
          cy={c}
          r={r}
          stroke={color}
          strokeWidth={stroke}
          fill="none"
          strokeLinecap="round"
          strokeDasharray={`${circumference} ${circumference}`}
          animatedProps={arcProps}
        />
      </Svg>
      {children}
    </View>
  );
}

/** Today's ring card: logged kcal vs the daily target, plus a ghost arc for the meal being built. */
function TodayCard({ consumed, incoming, target, petName, burst, onBurstDone }) {
  const { theme, type, font, space } = useTheme();
  const projected = consumed + incoming;
  const ringColor = target > 0 && consumed > target * 1.1 ? theme.error : theme.primary;
  const ghostColor = target > 0 && projected > target * 1.1 ? hexToRgba(theme.error, 0.35) : hexToRgba(theme.primary, 0.32);
  const remaining = Math.round(target - consumed);
  const pct = target > 0 ? Math.round((consumed / target) * 100) : 0;

  let note;
  if (consumed === 0 && incoming === 0) note = 'No meals logged today. Hungry tummies are waiting!';
  else if (remaining > 0) note = `${remaining} kcal left for ${petName || 'your pet'} today.`;
  else if (remaining === 0) note = 'Daily goal reached, perfectly portioned!';
  else note = `${-remaining} kcal over today's goal.`;

  return (
    <Card style={{ marginTop: 0 }} accessibilityLabel={`Today's intake: ${consumed} of ${target} kcal`}>
      <View style={styles.todayRow}>
        <View style={styles.ringWrap}>
          <CalorieRing
            value={target > 0 ? consumed / target : 0}
            ghost={target > 0 ? projected / target : 0}
            color={ringColor}
            ghostColor={ghostColor}
            trackColor={theme.surfaceAlt}
          >
            <Text style={styles.ringEmoji}>🍖</Text>
            <FitText width={84} style={[type.h2, styles.ringNumber, { color: theme.text }]}>{consumed}</FitText>
            <Text style={[type.caption, { color: theme.textMuted }]}>kcal{' '}</Text>
          </CalorieRing>
          <SuccessBurst play={burst} size={170} onDone={onBurstDone} />
        </View>

        <View style={styles.todayInfo}>
          <Text style={[type.overline, { color: theme.textSecondary }]}>Today's intake</Text>
          <Text style={[type.title, { color: theme.text, marginTop: space.xs }]}>
            {pct}% <Text style={[type.small, { color: theme.textSecondary }]}>of {target} kcal</Text>
          </Text>

          {consumed > 0 ? (
            <View style={[styles.legendRow, { marginTop: space.sm }]}>
              <View style={[styles.legendDot, { backgroundColor: ringColor }]} />
              <Text style={[type.caption, styles.flex1, { color: theme.textSecondary }]}>Logged today</Text>
            </View>
          ) : null}
          {incoming > 0 ? (
            <Animated.View entering={FadeIn.duration(200)} style={styles.legendRow}>
              <View style={[styles.legendDot, { backgroundColor: ghostColor }]} />
              <Text style={[type.caption, styles.flex1, { color: theme.textSecondary }]}>
                This meal <Text style={[font.bold ? { fontFamily: font.bold } : { fontWeight: '700' }, { color: theme.text }]}>+{incoming}</Text>
              </Text>
            </Animated.View>
          ) : null}

          <Text style={[type.small, { color: theme.text, marginTop: space.sm }]}>{note}</Text>
        </View>
      </View>
    </Card>
  );
}

const BAR_CAP = 1.3; // bars top out at 130 % of the daily target

/** One animated bar of the 7-day mini chart. */
function WeekBar({ entry, target, index, height }) {
  const { theme } = useTheme();
  const pending = entry.isToday && entry.cal == null;
  const hasCal = entry.cal != null && target > 0;
  const pct = hasCal ? entry.cal / target : 0;
  const ratio = hasCal ? Math.min(pct, BAR_CAP) / BAR_CAP : 0;
  const color = pct > 1.1 ? theme.error : pct < 0.9 ? theme.warning : theme.primary;
  const h = useSharedValue(0);

  useEffect(() => {
    h.value = withDelay(Math.min(index, 6) * 30, withTiming(ratio, timingConfig(400)));
  }, [ratio, index, h]);

  const barStyle = useAnimatedStyle(() => ({ height: Math.max(6, h.value * height) }));

  return (
    <View style={[styles.barTrack, { height }]}>
      {hasCal ? (
        <Animated.View style={[styles.bar, { backgroundColor: color }, barStyle]} />
      ) : (
        <View
          style={[
            styles.barStub,
            entry.upcoming || pending
              ? { borderWidth: 1.5, borderColor: pending ? theme.primary : theme.borderStrong, borderStyle: 'dashed', height: 16, borderRadius: 8 }
              : { backgroundColor: theme.border },
          ]}
        />
      )}
    </View>
  );
}

/** 7-day bar chart with a dashed goal line. */
function WeekBars({ days, target, height = 76 }) {
  const { theme, type, font } = useTheme();
  const goalBottom = height / BAR_CAP;
  return (
    <View accessible accessibilityLabel={`Daily calories this week: ${days.map(d => `${weekdayShort(d.date)} ${d.cal != null ? Math.round(d.cal) + ' kcal' : d.upcoming ? 'upcoming' : 'no meals'}`).join(', ')}`}>
      <View style={{ height }}>
        <View style={[styles.goalLine, { bottom: goalBottom }]} pointerEvents="none">
          {Array.from({ length: 22 }).map((_, i) => (
            // eslint-disable-next-line react/no-array-index-key
            <View key={i} style={[styles.goalDash, { backgroundColor: theme.borderStrong }]} />
          ))}
        </View>
        <View style={styles.barsRow}>
          {days.map((d, i) => (
            <WeekBar key={d.date} entry={d} target={target} index={i} height={height} />
          ))}
        </View>
      </View>
      <View style={styles.barsRow}>
        {days.map(d => (
          <Text
            key={d.date}
            style={[
              type.caption,
              styles.barLabel,
              { color: d.isToday ? theme.primary : theme.textMuted },
              d.isToday && (font.extrabold ? { fontFamily: font.extrabold } : { fontWeight: '800' }),
            ]}
          >
            {weekdayShort(d.date)}
          </Text>
        ))}
      </View>
    </View>
  );
}

/** Small number + label tile (tracked / missed / upcoming). */
function MiniStat({ value, label, tone }) {
  const { theme, type } = useTheme();
  const p = tone ? theme.pastel[tone] : null;
  return (
    <View style={[styles.miniStat, { backgroundColor: p ? p.bg : theme.surfaceAlt }]}>
      <Text style={[type.h3, { color: p ? p.fg : theme.textSecondary }]}>{value}</Text>
      <Text style={[type.caption, { color: p ? p.fg : theme.textSecondary }]} numberOfLines={1}>{label}{' '}</Text>
    </View>
  );
}

/** Pastel banner with an icon bubble, used for intake feedback and weekly insights. */
function ToneBanner({ status, heading, text, style }) {
  const { theme, type, radius } = useTheme();
  const p = theme.pastel[TONE_FOR_STATUS[status] || 'mint'];
  return (
    <Animated.View
      entering={FadeIn.duration(220)}
      style={[styles.banner, { backgroundColor: p.bg, borderColor: p.border, borderRadius: radius.md }, style]}
    >
      <View style={[styles.bannerIcon, { backgroundColor: theme.surface }]}>
        <Ionicons name={ICON_FOR_STATUS[status] || 'information-circle'} size={16} color={p.fg} />
      </View>
      <View style={styles.flex1}>
        {heading ? <Text style={[type.smallStrong, { color: p.fg, marginBottom: 2 }]}>{heading}</Text> : null}
        <Text style={[type.small, { color: theme.text }]}>{text}</Text>
      </View>
    </Animated.View>
  );
}

/** "Details ›" pill shown on tappable summary cards. */
function DetailsHint() {
  const { theme, type } = useTheme();
  return (
    <View style={[styles.detailsPill, { backgroundColor: theme.primaryLight }]}>
      <Text style={[type.caption, { color: theme.primary }]}>Details{' '}</Text>
      <Ionicons name="chevron-forward" size={12} color={theme.primary} />
    </View>
  );
}

/** Tappable calorie-target card (pet plan or generic calculator result). */
function PlanTargetCard({ title, subtitle, target, badges, hint, onPress, accessibilityLabel }) {
  const { theme, type, radius, space } = useTheme();
  const peach = theme.pastel.peach;
  return (
    <Card onPress={onPress} accessibilityLabel={accessibilityLabel} style={{ marginTop: 0 }}>
      <View style={styles.planHeader}>
        <View style={[styles.iconBubble, { backgroundColor: peach.bg, borderRadius: radius.md }]}>
          <Ionicons name="flame" size={20} color={peach.fg} />
        </View>
        <Text style={[type.title, styles.flex1, { color: theme.text }]}>{title}</Text>
        <DetailsHint />
      </View>

      <Text style={[type.small, { color: theme.textSecondary, marginTop: space.sm }]}>{subtitle}</Text>

      <View style={[styles.targetBanner, { backgroundColor: theme.primaryLight, borderRadius: radius.lg }]}>
        <Text style={[type.overline, { color: theme.primary }]}>Daily goal{' '}</Text>
        <Animated.Text key={target} entering={fadeIn(0, 160)} style={[type.display, { color: theme.primary, marginTop: space.xs }]}>
          {target} <Text style={[type.bodyStrong, { color: theme.primary }]}>kcal / day</Text>{' '}
        </Animated.Text>
      </View>

      {badges && badges.length > 0 ? (
        <View style={[styles.wrapRow, { marginTop: space.md }]}>
          {badges.map(b => (
            <Badge key={b.label} label={b.label} icon={b.icon} tone={b.tone} />
          ))}
        </View>
      ) : null}
      {hint ? <Text style={[type.caption, { color: theme.textSecondary, marginTop: space.sm }]}>{hint}</Text> : null}

      <View style={styles.tapHint}>
        <Text style={[type.caption, { color: theme.textMuted }]}>Tap to see how it is worked out{' '}</Text>
        <Ionicons name="arrow-forward" size={12} color={theme.textMuted} />
      </View>
    </Card>
  );
}

/** Horizontal pet "pill" with a species bubble, press feedback and loading paw. */
function PetChip({ pet, selected, loading, index, onPress }) {
  const { theme, type, font } = useTheme();
  const { animatedStyle, handlers } = usePressScale(0.96);
  const entering = enteringFor(index, { from: 'right' });
  const enterOk = useEntranceAllowed(!!entering);
  const isGeneric = pet.id === GENERIC_PET_ID;
  const species = pet.species?.toLowerCase();
  const isCatOrDog = species === 'cat' || species === 'dog';
  const fg = selected ? theme.onPrimary : theme.text;

  return (
    <Animated.View entering={enterOk ? entering : undefined}>
      <AnimatedPressable
        onPress={onPress}
        {...handlers}
        accessibilityRole="button"
        accessibilityLabel={pet.name}
        accessibilityState={{ selected, busy: loading }}
        style={[
          styles.petChip,
          { backgroundColor: selected ? theme.primary : theme.surface, borderColor: selected ? theme.primary : theme.border },
          animatedStyle,
        ]}
      >
        <View style={[styles.petBubble, { backgroundColor: selected ? theme.surface : theme.primaryLight }]}>
          {isGeneric ? (
            <Ionicons name="calculator-outline" size={15} color={theme.primary} />
          ) : (
            isCatOrDog ? <PetFace species={species} size={18} /> : <Text style={styles.petEmoji}>🐾</Text>
          )}
        </View>
        <Text
          numberOfLines={1}
          style={[type.smallStrong, { color: fg }, selected && (font.bold ? { fontFamily: font.bold } : { fontWeight: '700' })]}
        >
          {pet.name}
        </Text>
        {loading ? <PawSpinner size={14} color={selected ? theme.onPrimary : theme.primary} /> : null}
      </AnimatedPressable>
    </Animated.View>
  );
}

/** Big cat/dog choice tile for the generic calculator. */
function SpeciesTile({ species, label, selected, onPress }) {
  const { theme, type, radius } = useTheme();
  const { animatedStyle, handlers } = usePressScale(0.96);
  return (
    <AnimatedPressable
      onPress={onPress}
      {...handlers}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected }}
      style={[
        styles.speciesTile,
        {
          borderRadius: radius.lg,
          backgroundColor: selected ? theme.primaryLight : theme.surface,
          borderColor: selected ? theme.primary : theme.border,
        },
        animatedStyle,
      ]}
    >
      <PetFace species={species} size={36} style={styles.speciesFace} />
      <Text style={[type.title, { color: selected ? theme.primary : theme.text }]}>{label}{' '}</Text>
      {selected ? (
        <View style={[styles.tileCheck, { backgroundColor: theme.primary }]}>
          <Ionicons name="checkmark" size={12} color={theme.onPrimary} />
        </View>
      ) : null}
    </AnimatedPressable>
  );
}

/** Food choice tile: emoji bubble, name and kcal per 100 g. */
function FoodTile({ food, selected, index, onPress }) {
  const { theme, type, radius } = useTheme();
  const { animatedStyle, handlers } = usePressScale(0.96);
  const entering = enteringFor(index);
  const enterOk = useEntranceAllowed(!!entering);
  const custom = !(food.caloriesPer100g > 0);
  const { label, emoji } = splitFoodName(food.name);
  const peach = theme.pastel.peach;

  return (
    <Animated.View entering={enterOk ? entering : undefined} style={styles.foodCell}>
      <AnimatedPressable
        onPress={onPress}
        {...handlers}
        accessibilityRole="button"
        accessibilityLabel={custom ? label : `${label}, ${food.caloriesPer100g} kcal per 100 grams`}
        accessibilityState={{ selected }}
        style={[
          styles.foodTile,
          {
            borderRadius: radius.md,
            backgroundColor: selected ? theme.primaryLight : theme.surface,
            borderColor: selected ? theme.primary : theme.border,
          },
          animatedStyle,
        ]}
      >
        <View style={[styles.foodBubble, { backgroundColor: custom ? theme.surfaceAlt : peach.bg }]}>
          {custom ? (
            <Ionicons name="create-outline" size={18} color={theme.textSecondary} />
          ) : (
            <Text style={styles.foodEmoji}>{emoji}</Text>
          )}
        </View>
        <View style={styles.foodText}>
          <Text style={[type.caption, styles.centerText, { color: theme.text }]} numberOfLines={2}>{label}{' '}</Text>
          <Text style={[type.caption, styles.centerText, { color: theme.textMuted }]} numberOfLines={1}>
            {custom ? 'Your own values' : `${food.caloriesPer100g} kcal/100g`}{' '}
          </Text>
        </View>
        {selected ? (
          <View style={[styles.tileCheck, { backgroundColor: theme.primary }]}>
            <Ionicons name="checkmark" size={11} color={theme.onPrimary} />
          </View>
        ) : null}
      </AnimatedPressable>
    </Animated.View>
  );
}

/** Tiny neutral pill for one macro value. */
function MacroPill({ label, value, color }) {
  const { theme, type } = useTheme();
  return (
    <View style={[styles.macroPill, { backgroundColor: theme.surfaceAlt }]}>
      <View style={[styles.legendDot, { backgroundColor: color }]} />
      <Text style={[type.caption, { color: theme.text }]}>{label} {value}g{' '}</Text>
    </View>
  );
}

export default function NutritionTrackingScreen({ navigation, route }) {
  const { theme, type, font, space, radius } = useTheme();
  const toast = useToast();
  const paramPetId = route?.params?.petId || null;
  const [petId, setPetId] = useState('');
  const [userPets, setUserPets] = useState([]);
  // Nothing is picked for the user: null shows "Whose meals?".
  const [selectedPet, setSelectedPet] = useState(null);
  const [petsLoaded, setPetsLoaded] = useState(false);

  const [logs, setLogs] = useState([]);
  const [submitting, setSubmitting] = useState(false);
  const [loadError, setLoadError] = useState(null);
  // Pets list failed to load (offline) - the generic calculator still works.
  const [petsError, setPetsError] = useState(null);
  const [petsRetrying, setPetsRetrying] = useState(false);
  const [form, setForm] = useState(EMPTY_FORM);
  const [selectedPopularFood, setSelectedPopularFood] = useState(null);
  const [draftFoods, setDraftFoods] = useState([]);
  // "Your meal moved to Bella" after picking a pet with a calculator meal in progress.
  const [movedHint, setMovedHint] = useState(null);
  // Which day the meal being built is for: 'today' (default) or 'yesterday'.
  const [mealDay, setMealDay] = useState('today');

  // Calorie targets states
  const [dailyCalorieTarget, setDailyCalorieTarget] = useState(2000);
  const [selectedBreed, setSelectedBreed] = useState(null);
  // How the target was derived - shown on the plan detail screen
  const [planInfo, setPlanInfo] = useState(null);
  const [genericSpecies, setGenericSpecies] = useState(null);
  // Bumped once a logged meal has been reloaded - plays the paw burst on the
  // today ring, then reset to 0 so a remounted card never replays it.
  const [burst, setBurst] = useState(0);
  const [petLoadingId, setPetLoadingId] = useState(null);
  // Which pet the meals on screen belong to (null while they load), so "No meals
  // yet" never flashes for a pet whose meals are still coming.
  const [logsPetId, setLogsPetId] = useState(null);

  // Id of the pet whose data should be on screen - lets late responses for a
  // previously selected pet be ignored. Also guards setState after unmount.
  const activePetRef = useRef(null);
  // Id of the pet whose logs are on screen now (refreshes then happen in place).
  const logsForRef = useRef(null);
  const mountedRef = useRef(true);
  const submittingRef = useRef(false);
  // True while the meal being built has typed work (kept current every render).
  const dirtyRef = useRef(false);
  const appliedParamRef = useRef(null);

  useEffect(() => {
    mountedRef.current = true;
    initGenericPet();
    return () => { mountedRef.current = false; };
  }, []);

  const selectedPetRef = useRef(null);
  selectedPetRef.current = selectedPet;

  // Load logs whenever a different profile is selected
  useEffect(() => {
    if (selectedPet?.id && selectedPet.id !== GENERIC_PET_ID) {
      loadPetData(selectedPet.id);
    }
  }, [selectedPet?.id]);

  // Opened for a pet (pet profile) or the param changed later: select that pet.
  useEffect(() => {
    if (!petsLoaded || !paramPetId || appliedParamRef.current === paramPetId) return;
    const match = userPets.find(p => p.id === paramPetId && isRealPetRow(p));
    // Not found (removed, or not loaded yet): stay on "Whose meals?". A later
    // pets refresh (on focus) tries again.
    if (!match) return;
    appliedParamRef.current = paramPetId;
    requestSelectPet(match);
  }, [paramPetId, petsLoaded, userPets]);

  // Leaving with a meal in progress asks first (not after a save: the meal is cleared then).
  useEffect(() => navigation.addListener('beforeRemove', (e) => {
    if (!dirtyRef.current) return;
    e.preventDefault();
    Alert.alert('Discard this meal?', "What you've entered won't be saved.", [
      { text: 'Keep editing', style: 'cancel' },
      { text: 'Discard', style: 'destructive', onPress: () => navigation.dispatch(e.data.action) },
    ]);
  }), [navigation]);

  // On re-focus: re-fetch pet list so breed/weight updates (AI scans, profile
  // edits, a pet just added) appear, and reload logs (they may have been
  // deleted on the history screen - that invalidates the cache, so this
  // refetches). Runs after the Back transition so it never stutters.
  const refreshOnFocus = async () => {
    const current = selectedPetRef.current;
    try {
      const res = await petApi.getAll();
      if (!mountedRef.current) return;
      const allPets = res?.data?.pets || [];
      const petsList = allPets.filter(isRealPetRow);
      setUserPets([...petsList, makeGenericPet()]);
      setPetsError(null);
      // The pets cache is shared with other screens: store the full list.
      await setCachedPets(allPets);
      if (!mountedRef.current) return;

      // If a pet is currently selected, refresh its data from the new list
      if (current && current.id !== GENERIC_PET_ID) {
        const updated = petsList.find(p => p.id === current.id);
        if (!updated) {
          // Pet was removed elsewhere - back to "Whose meals?"
          selectPet(null);
          return;
        }
        if (JSON.stringify(updated) !== JSON.stringify(current)) {
          setSelectedPet(updated);
        }
      }
    } catch (e) {
      // Non-fatal - keep existing data
    }
    if (current && current.id !== GENERIC_PET_ID && mountedRef.current) loadPetData(current.id);
  };
  const refreshOnFocusRef = useRef(refreshOnFocus);
  refreshOnFocusRef.current = refreshOnFocus;
  const firstFocusRef = useRef(true);

  useFocusEffect(
    useCallback(() => {
      // Skip the very first focus - initGenericPet already handles that
      if (firstFocusRef.current) {
        firstFocusRef.current = false;
        return undefined;
      }
      const task = InteractionManager.runAfterInteractions(() => refreshOnFocusRef.current());
      return () => task.cancel();
    }, [])
  );

  // Derive the calorie plan from the pet profile (species, breed, weight, age).
  // A layout effect, so it is set before the first paint: a plain effect let one
  // frame show the "only cats and dogs" notice for a cat or dog just picked.
  useLayoutEffect(() => {
    if (!selectedPet) return;
    if (selectedPet.id === GENERIC_PET_ID) return;
    const species = (selectedPet.species || '').toLowerCase();
    const isCat = species === 'cat';
    const isDog = species === 'dog';

    if (isCat || isDog) {
      const breed = findMatchingBreed(selectedPet.breed, species) || (isCat
        ? { id: 'generic_cat', name: 'Cat (Generic)', type: 'cat', avgWeight: 4.5, factor: 1.2 }
        : { id: 'generic_dog', name: 'Dog (Generic)', type: 'dog', avgWeight: 15.0, factor: 1.6 });
      const profileWeight = getProfileWeight(selectedPet);
      const weightUsed = profileWeight || breed.avgWeight;
      const lifeStage = getLifeStage(species, selectedPet.age_years);
      const effectiveFactor = lifeStage.apply(breed.factor);

      setSelectedBreed(breed);
      setPlanInfo({
        weightUsed,
        weightSource: profileWeight ? 'profile' : 'breed',
        breedFactor: breed.factor,
        factor: effectiveFactor,
        lifeStage: lifeStage.label,
        ageYears: Number.isFinite(parseNum(selectedPet.age_years)) ? parseNum(selectedPet.age_years) : null,
      });
      setDailyCalorieTarget(calcDailyTarget(weightUsed, effectiveFactor));
    } else {
      setSelectedBreed(null);
      setPlanInfo(null);
      setDailyCalorieTarget(2000);
    }
  }, [selectedPet]);

  const resetMeal = () => {
    setSelectedPopularFood(null);
    setDraftFoods([]);
    setForm(EMPTY_FORM);
    setMovedHint(null);
    setMealDay('today');
  };

  /** Show `pet` (null = nothing picked). keepMeal carries the meal in progress over. */
  const selectPet = (pet, { keepMeal = false } = {}) => {
    activePetRef.current = pet ? pet.id : null;
    logsForRef.current = null;
    setLogsPetId(null);
    setBurst(0);
    setSelectedPet(pet);
    setPetId(pet ? pet.id : '');
    setLogs([]);
    setLoadError(null);
    setGenericSpecies(null);
    setMealDay('today');
    if (!keepMeal) resetMeal();
    if (!pet || pet.id === GENERIC_PET_ID) {
      setSelectedBreed(null);
      setPlanInfo(null);
      setDailyCalorieTarget(2000);
    }
  };

  /** Chip tap or route param: keeps a calculator meal, asks before dropping a pet's meal. */
  const requestSelectPet = (pet) => {
    const current = selectedPetRef.current;
    if ((pet ? pet.id : null) === (current ? current.id : null)) return;
    if (!dirtyRef.current) {
      selectPet(pet);
      return;
    }
    if (current?.id === GENERIC_PET_ID && pet && pet.id !== GENERIC_PET_ID && isCatOrDogPet(pet)) {
      selectPet(pet, { keepMeal: true });
      setMovedHint(`Your meal moved to ${pet.name}`);
      return;
    }
    Alert.alert('Discard this meal?', "What you've entered won't be saved.", [
      { text: 'Keep editing', style: 'cancel' },
      { text: 'Discard', style: 'destructive', onPress: () => selectPet(pet) },
    ]);
  };

  const initGenericPet = async () => {
    // ── 1. Try cache first ────────────────────────────────────────────
    try {
      const cachedPets = await getCachedPets();
      // A pet passed in that the cache doesn't know yet (just added): ask the server.
      if (cachedPets !== null && (!paramPetId || cachedPets.some(p => p.id === paramPetId))) {
        if (!mountedRef.current) return;
        const realPets = cachedPets.filter(isRealPetRow);
        setUserPets([...realPets, makeGenericPet()]);
        setPetsLoaded(true);
        return;
      }
    } catch (err) {
      console.log('Error checking pet cache:', err);
    }

    // ── 2. Cache miss - fetch from backend ────────────────────────────
    let realPets = [];
    try {
      const res = await petApi.getAll();
      const petsList = res?.data?.pets || [];

      // Never delete pets from here - a real pet could share this name.
      realPets = petsList.filter(isRealPetRow);
      try {
        await setCachedPets(petsList);
      } catch (cacheErr) {
        console.log('Error caching pets list:', cacheErr);
      }
    } catch (err) {
      console.log('Error initializing generic pet:', err);
      if (mountedRef.current) setPetsError(getErrorMessage(err, "Couldn't load your pets."));
    } finally {
      if (mountedRef.current) {
        // Define a completely virtual (client-side only) calculator profile.
        // Even if the pets request failed, the calculator stays usable.
        setUserPets([...realPets, makeGenericPet()]);
        setPetsLoaded(true);
      }
    }
  };

  // Retry for the pets list after a failed first load (keeps the current selection).
  const reloadPets = async () => {
    if (petsRetrying) return;
    setPetsRetrying(true);
    try {
      const res = await petApi.getAll();
      const allPets = res?.data?.pets || [];
      const realPets = allPets.filter(isRealPetRow);
      await setCachedPets(allPets);
      if (!mountedRef.current) return;
      setUserPets([...realPets, makeGenericPet()]);
      setPetsError(null);
    } catch (err) {
      if (mountedRef.current) setPetsError(getErrorMessage(err, "Couldn't load your pets."));
    } finally {
      if (mountedRef.current) setPetsRetrying(false);
    }
  };

  const loadPetData = async (targetId, { forceRefresh = false } = {}) => {
    const activeId = targetId || petId;
    if (!activeId) return;

    // The virtual generic pet has no server-side data - never hit the API for it
    if (activeId === GENERIC_PET_ID) {
      setLogs([]);
      return;
    }

    // ── 1. Try AsyncStorage cache first (skip on forced refresh) ──────────
    if (!forceRefresh) {
      const cachedLogs = await getCachedLogs(activeId);
      if (cachedLogs !== null) {
        if (mountedRef.current && activePetRef.current === activeId) {
          logsForRef.current = activeId;
          setLogs(cachedLogs);
          setLogsPetId(activeId);
          setLoadError(null);
        }
        return;
      }
    }

    // ── 2. Cache miss / stale - fetch from backend ────────────────────────
    // Loader card only the first time; meals already on screen refresh in place.
    const showLoader = logsForRef.current !== activeId;
    if (showLoader) setPetLoadingId(activeId);
    try {
      const logsRes = await nutritionApi.getLogs(activeId);
      const freshLogs = logsRes?.data?.logs || [];

      // Persist to AsyncStorage for subsequent fast loads
      setCachedLogs(activeId, freshLogs);

      if (mountedRef.current && activePetRef.current === activeId) {
        logsForRef.current = activeId;
        setLogs(freshLogs);
        setLogsPetId(activeId);
        setLoadError(null);
        return true;
      }
    } catch (e) {
      console.log('Error loading pet data:', e);
      if (mountedRef.current && activePetRef.current === activeId) {
        setLoadError(getErrorMessage(e, "Couldn't load meals. Check your connection and try again."));
      }
    } finally {
      if (mountedRef.current && showLoader) {
        setPetLoadingId(current => (current === activeId ? null : current));
      }
    }
  };

  const getActiveFoodList = () => {
    if (!selectedPet) return GENERIC_FOODS;
    if (selectedPet.id === GENERIC_PET_ID) {
      if (genericSpecies === 'cat') return CAT_FOODS;
      if (genericSpecies === 'dog') return DOG_FOODS;
      return GENERIC_FOODS;
    }
    const species = (selectedPet.species || '').toLowerCase();
    if (species === 'cat') return CAT_FOODS;
    if (species === 'dog') return DOG_FOODS;
    return GENERIC_FOODS;
  };

  const isCustomFood = (food) => !!food && !(food.caloriesPer100g > 0);

  const getCalculatedFoodCalories = () => {
    const qty = parseNum(form.quantity_grams);
    if (isNaN(qty) || qty <= 0) return 0;
    if (selectedPopularFood && selectedPopularFood.caloriesPer100g > 0) {
      return Math.round((qty * selectedPopularFood.caloriesPer100g) / 100);
    }
    const manualCal = parseNum(form.calories);
    return isNaN(manualCal) || manualCal < 0 ? 0 : Math.round(manualCal);
  };

  /** Macros (g) for the current form entry - only known for database foods. */
  const getCalculatedMacros = () => {
    const qty = parseNum(form.quantity_grams);
    const food = selectedPopularFood;
    if (!food || isCustomFood(food) || isNaN(qty) || qty <= 0) return null;
    return {
      protein_g: round1((qty * (food.protein || 0)) / 100),
      fat_g: round1((qty * (food.fat || 0)) / 100),
      carbs_g: round1((qty * (food.carbs || 0)) / 100),
    };
  };

  /** The form entry as a loggable item, or null when incomplete. */
  const getFormItem = () => {
    const calories = getCalculatedFoodCalories();
    const foodItemName = stripEmoji(form.food_item || (selectedPopularFood && !isCustomFood(selectedPopularFood) ? selectedPopularFood.name : ''));
    const quantityGrams = parseNum(form.quantity_grams);
    if (!foodItemName || isNaN(quantityGrams) || quantityGrams <= 0 || calories <= 0) return null;
    return {
      food_item: foodItemName,
      quantity_grams: round1(quantityGrams),
      calories,
      ...(getCalculatedMacros() || {}),
    };
  };

  const getDayConsumedCalories = (dateStr) =>
    logs
      .filter(l => l.log_date === dateStr)
      .reduce((sum, l) => sum + (parseNum(l.calories) || 0), 0);

  const getTodayConsumedCalories = () => getDayConsumedCalories(toLocalDateStr());

  // A Yesterday meal is compared with yesterday's total, never today's.
  const isYesterdayMeal = mealDay === 'yesterday' && !!selectedPet && selectedPet.id !== GENERIC_PET_ID;

  const getIntakeFeedback = () => {
    const current = isYesterdayMeal
      ? getDayConsumedCalories(mealDayDateStr('yesterday'))
      : getTodayConsumedCalories();
    const draftCal = draftFoods.reduce((sum, item) => sum + (parseNum(item.calories) || 0), 0);
    const incoming = draftCal + getCalculatedFoodCalories();
    const projected = Math.round(current + incoming);
    const target = dailyCalorieTarget;

    if (projected === 0 || !(target > 0)) return null;

    const diff = target - projected;
    const name = selectedPet && selectedPet.id !== GENERIC_PET_ID ? selectedPet.name : null;

    if (isYesterdayMeal) {
      if (projected < target * 0.9) {
        return {
          status: 'under',
          text: `${projected} kcal for yesterday, about ${Math.round(diff)} under ${possessive(name)} daily goal.`,
        };
      }
      if (projected > target * 1.1) {
        return {
          status: 'over',
          text: `${Math.round(-diff)} kcal over ${possessive(name)} daily goal for yesterday.`,
        };
      }
      return {
        status: 'good',
        text: `Right on ${possessive(name)} goal for yesterday.`,
      };
    }

    if (projected < target * 0.9) {
      return {
        status: 'under',
        text: `${projected} kcal so far. ${name || 'Your pet'} needs about ${Math.round(diff)} more today.`,
      };
    } else if (projected > target * 1.1) {
      return {
        status: 'over',
        text: `${Math.round(-diff)} kcal over ${possessive(name)} daily goal. A smaller portion next time helps.`,
      };
    } else {
      return {
        status: 'good',
        text: `Right on ${possessive(name)} goal for today.`,
      };
    }
  };

  /** Plain words for what the food form still needs, or null when it is complete. */
  const getFormProblem = () => {
    const quantityGrams = parseNum(form.quantity_grams);
    const foodItemName = stripEmoji(form.food_item);
    const who = selectedPet && selectedPet.id !== GENERIC_PET_ID ? selectedPet.name : 'your pet';
    if (!selectedPopularFood && !foodItemName) return 'Pick a food first.';
    if (!foodItemName) return 'Give this food a name.';
    if (isNaN(quantityGrams) || quantityGrams <= 0) return `How many grams did ${who} eat?`;
    if (getCalculatedFoodCalories() <= 0) return `How many calories are in ${foodItemName}?`;
    return null;
  };

  /** Anything typed into the food form (picking a tile alone does not count). */
  const hasFormInput = () =>
    !!(String(form.quantity_grams).trim() ||
      String(form.calories).trim() ||
      (isCustomFood(selectedPopularFood) && String(form.food_item).trim()));

  const addFoodToMeal = () => {
    const problem = getFormProblem();
    if (problem) return Alert.alert('One more thing', problem);

    const item = getFormItem();
    if (!item) return;
    setDraftFoods(prev => [...prev, { id: `${Date.now()}_${prev.length}`, ...item }]);
    setForm(EMPTY_FORM);
    setSelectedPopularFood(null);
  };

  const removeDraftFood = (id) => {
    setDraftFoods(prev => prev.filter(item => item.id !== id));
  };

  const addLog = async () => {
    if (submittingRef.current) return; // double-tap guard
    // Saving needs a real pet; the button only shows for one.
    if (!petId || petId === GENERIC_PET_ID) return;

    const targetPetId = petId;
    const targetPetName = selectedPet?.name;
    // Local calendar date - UTC would file late-night meals under the wrong day.
    // Worked out now, so a meal saved just after midnight lands on the right day.
    const savedDay = mealDay === 'yesterday' ? 'yesterday' : 'today';
    const logDate = mealDayDateStr(savedDay);
    const itemsToLog = [...draftFoods];
    const formItem = getFormItem();
    // Half-filled food: say what is missing instead of silently dropping it.
    if (!formItem && hasFormInput()) {
      return Alert.alert('One more thing', getFormProblem() || 'Pick a food first.');
    }
    if (formItem) itemsToLog.push({ id: `${Date.now()}_form`, ...formItem });

    if (itemsToLog.length === 0) {
      return Alert.alert('One more thing', 'Pick a food first.');
    }

    submittingRef.current = true;
    setSubmitting(true);
    let loggedCount = 0;
    let allLogged = false;
    try {
      for (const item of itemsToLog) {
        await nutritionApi.addLog({
          pet_id: targetPetId,
          log_date: logDate,
          food_item: item.food_item,
          quantity_grams: item.quantity_grams,
          calories: item.calories,
          protein_g: item.protein_g,
          fat_g: item.fat_g,
          carbs_g: item.carbs_g,
          notes: '',
        });
        loggedCount += 1;
      }
      if (mountedRef.current) {
        toast.success(savedDay === 'yesterday'
          ? `Saved to ${possessive(targetPetName)} meals for yesterday`
          : `Saved to ${possessive(targetPetName)} meals`);
        resetMeal();
      }
      allLogged = true;
    } catch (err) {
      if (mountedRef.current) {
        // Keep only the items that were NOT saved so a retry doesn't duplicate entries
        const remaining = itemsToLog.slice(loggedCount);
        setDraftFoods(remaining);
        setForm(EMPTY_FORM);
        setSelectedPopularFood(null);
        const msg = getErrorMessage(err, "Couldn't save this meal.");
        Alert.alert(
          "Couldn't save the meal",
          loggedCount > 0
            ? `${loggedCount} of ${itemsToLog.length} foods were saved. The other ${remaining.length} are still in this meal. (${msg})`
            : msg
        );
      }
    } finally {
      submittingRef.current = false;
      if (mountedRef.current) setSubmitting(false);
      if (loggedCount > 0) {
        // Invalidate AsyncStorage cache so the reload always fetches fresh data
        try {
          await invalidateCache(targetPetId);
          const reloaded = await loadPetData(targetPetId, { forceRefresh: true });
          // Celebrate only after the reload, when the today ring shows the
          // new total for the same pet (a Yesterday meal does not change it).
          if (savedDay === 'today' && allLogged && reloaded && mountedRef.current && activePetRef.current === targetPetId) {
            setBurst(n => n + 1);
          }
        } catch (_e) {
          // loadPetData reports its own errors; never leak a rejection from here
        }
      }
    }
  };

  // ── Week-anchored analytics ─────────────────────────────────────────────
  // Week 1 starts from the pet's very first log date.
  // Week 2 = Day 8-14, Week 3 = Day 15-21, etc.
  // We always display the CURRENT week the pet is in.
  // Daily totals are derived from the full log list using local calendar
  // dates, so the chart always agrees with the logs shown below it.
  const dailyTotals = groupCaloriesByDate(logs);

  const getFirstLogDate = () => {
    const dates = logs.map(l => l.log_date).filter(Boolean);
    if (dates.length === 0) return null;
    dates.sort(); // ascending - earliest first
    return dates[0];
  };

  const buildFullDateRange = () => {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const firstLog = getFirstLogDate();
    if (!firstLog) return [];

    // Parse first log date as local midnight
    const [fy, fm, fd] = firstLog.split('-').map(Number);
    const firstLogDate = new Date(fy, fm - 1, fd);
    firstLogDate.setHours(0, 0, 0, 0);

    // Days elapsed since first log (0-indexed). Math.round absorbs DST hour shifts;
    // clamp at 0 in case a log is dated in the future (e.g. timezone change).
    const daysSinceFirst = Math.max(0, Math.round((today - firstLogDate) / (1000 * 60 * 60 * 24)));

    // Current week index (0-based) and its start date
    const currentWeekIndex = Math.floor(daysSinceFirst / 7);
    const weekStartDate = new Date(firstLogDate);
    weekStartDate.setDate(firstLogDate.getDate() + currentWeekIndex * 7);

    const range = [];
    for (let i = 0; i < 7; i++) {
      const cursor = new Date(weekStartDate);
      cursor.setDate(weekStartDate.getDate() + i);
      const key = toLocalDateStr(cursor);
      const cal = dailyTotals[key];
      const hasData = cal != null;
      const isFuture = cursor.getTime() > today.getTime();
      const isToday = cursor.getTime() === today.getTime();

      range.push({
        date: key,
        cal: hasData ? cal : null,
        dayNum: i + 1, // Day 1 – 7 within this week
        globalDay: currentWeekIndex * 7 + i + 1, // overall day count since first log
        missed: !isFuture && !isToday && !hasData, // only strictly past days can be missed
        upcoming: isFuture,
        isToday,
      });
    }
    return range;
  };

  const fullDateRange = buildFullDateRange();
  const weekNumber = fullDateRange.length > 0
    ? Math.floor((fullDateRange[0].globalDay - 1) / 7) + 1
    : 1;
  // "12 to 18 Dec": the same 7 days the weekly report counts.
  const weekRange = fullDateRange.length > 0
    ? weekRangeLabel(fullDateRange[0].date, fullDateRange[fullDateRange.length - 1].date)
    : '';

  // Elapsed days = past days + today (not future/upcoming)
  const elapsedDays = fullDateRange.filter(d => !d.upcoming).length;
  const total7DayConsumed = fullDateRange.reduce((sum, d) => sum + (d.cal || 0), 0);
  // Target only counts elapsed days - future days aren't penalised
  const target7Day = dailyCalorieTarget * elapsedDays;
  // Uncapped percentage drives the colour; the bar width is capped at 100%
  const rawPercent7Day = target7Day > 0 ? (total7DayConsumed / target7Day) * 100 : 0;
  const progressPercent7Day = Math.min(rawPercent7Day, 100);
  const daysTracked = fullDateRange.filter(d => d.cal != null).length;
  const missedDays = fullDateRange.filter(d => d.missed).length;
  const upcomingDays = fullDateRange.filter(d => d.upcoming).length;

  const get7DayInsight = () => {
    if (elapsedDays === 0 || !(dailyCalorieTarget > 0)) return null;

    // Only days with actual entries (today without meals is neither missed nor logged)
    const loggedDays = fullDateRange.filter(d => !d.upcoming && d.cal != null);
    const overDays   = loggedDays.filter(d => (d.cal / dailyCalorieTarget) > 1.10);
    const underDays  = loggedDays.filter(d => (d.cal / dailyCalorieTarget) < 0.90);
    const worstDay   = loggedDays.reduce((max, d) => (!max || d.cal > max.cal ? d : max), null);

    const trackedNote = `${loggedDays.length} of ${elapsedDays} day${elapsedDays > 1 ? 's' : ''} tracked`;
    const missedNote  = missedDays > 0 ? `, ${missedDays} missed` : '';
    const upcomingNote = upcomingDays > 0 ? `, ${upcomingDays} upcoming` : '';
    const weekSummary = `This week: ${total7DayConsumed.toFixed(0)} of ${target7Day} kcal (${trackedNote}${missedNote}${upcomingNote}).`;

    // Priority 1: any day over 110%
    if (overDays.length > 0) {
      const worstExcess = Math.round(worstDay.cal - dailyCalorieTarget);
      return {
        status: 'over',
        heading: 'Over the daily goal',
        text: `${worstDay.cal.toFixed(0)} kcal on ${prettyDate(worstDay.date)}, ${worstExcess} kcal over the ${dailyCalorieTarget} kcal daily goal. ${weekSummary}`,
      };
    }

    // Priority 2: all logged days under target
    if (loggedDays.length > 0 && underDays.length === loggedDays.length) {
      const deficit = Math.round(dailyCalorieTarget - (total7DayConsumed / loggedDays.length));
      return {
        status: 'under',
        heading: 'Under the goal every day',
        text: `Every day with meals was under the ${dailyCalorieTarget} kcal daily goal, about ${deficit} kcal a day short. ${weekSummary}`,
      };
    }

    // Priority 3: nothing logged yet this week
    if (loggedDays.length === 0) {
      return {
        status: 'under',
        heading: 'No meals this week yet',
        text: 'Add a meal each day to see how this week is going.',
      };
    }

    // Priority 4: on track
    const avgLogged = total7DayConsumed / loggedDays.length;
    return {
      status: 'ok',
      heading: 'On track',
      text: `About ${avgLogged.toFixed(0)} kcal a day on days with meals, close to the ${dailyCalorieTarget} kcal daily goal. ${weekSummary}`,
    };
  };


  const insight7Day = get7DayInsight();

  // Kept current every render for the Back guard and pet switching.
  dirtyRef.current = draftFoods.length > 0 || hasFormInput();

  if (!petsLoaded) {
    return <FullScreenLoader message="Filling the food bowl…" />;
  }

  // ── Display-only values derived from the existing helpers ───────────────
  const hasSelection = !!selectedPet;
  const isGenericSelected = selectedPet?.id === GENERIC_PET_ID;
  const isRealSelected = hasSelection && !isGenericSelected;
  const isPetLoading = isRealSelected && petLoadingId === selectedPet.id;
  const logsReady = isRealSelected && logsPetId === selectedPet.id;
  const hasRealPets = userPets.some(p => p.id !== GENERIC_PET_ID);
  const todayConsumed = Math.round(getTodayConsumedCalories());
  const draftTotal = Math.round(draftFoods.reduce((sum, item) => sum + (parseNum(item.calories) || 0), 0));
  const formCalories = getCalculatedFoodCalories();
  const mealIncoming = draftTotal + formCalories;
  const intakeFeedback = getIntakeFeedback();
  const formMacros = getCalculatedMacros();
  const mealCount = draftFoods.length + (getFormItem() ? 1 : 0);
  const saveLabel = mealCount > 1 ? `Save meal (${mealCount} foods)` : 'Save meal';
  const weekTone = rawPercent7Day > 110 ? 'rose' : rawPercent7Day < 90 ? 'butter' : 'mint';
  const boldFace = font.bold ? { fontFamily: font.bold } : { fontWeight: '700' };

  const openAddPet = () => navigation.navigate('AddPet', { backAfterSave: true });

  // Opens the pet edit sheet to add a weight. Goes back to the pet profile when
  // it is already in the stack (never a second copy). The plan updates on return.
  const openWeightEdit = () => {
    if (!isRealSelected) return;
    const routes = navigation.getState()?.routes || [];
    const existing = routes.find(r => r.name === 'PetDetail' && r.params?.petId === selectedPet.id);
    if (existing) {
      navigation.popTo('PetDetail', { ...existing.params, edit: true });
    } else {
      navigation.navigate('PetDetail', {
        petId: selectedPet.id,
        petName: selectedPet.name,
        petSpecies: selectedPet.species,
        edit: true,
      });
    }
  };

  const petChips = userPets.map((p, i) => (
    <PetChip
      key={p.id}
      pet={p}
      index={i}
      selected={selectedPet?.id === p.id}
      loading={petLoadingId === p.id}
      onPress={() => {
        if (petLoadingId || submitting) return;
        requestSelectPet(p);
      }}
    />
  ));

  const addPetRow = (
    <View style={[styles.infoRow, { alignItems: 'center', marginTop: space.md }]}>
      <Text style={[type.small, styles.flex1, { color: theme.textSecondary }]}>Add a pet to save meals</Text>
      <Button title="Add pet" size="sm" variant="secondary" icon="add" onPress={openAddPet} />
    </View>
  );

  // ── "Add a meal" card (pets and the calculator) ─────────────────────────
  const addMealSection = selectedBreed ? (
    <>
      <SectionTitle title="Add a meal" subtitle="Pick a food, then enter the portion" />
      <Card style={{ marginTop: 0 }}>
        {movedHint && dirtyRef.current ? (
          <View style={[styles.infoRow, { marginBottom: space.md }]}>
            <Ionicons name="swap-horizontal" size={16} color={theme.primary} />
            <Text style={[type.small, styles.flex1, { color: theme.primary }]}>{movedHint}</Text>
          </View>
        ) : null}
        <Text style={[type.smallStrong, { color: theme.text, marginBottom: space.sm }]}>Pick a food</Text>
        <View style={styles.foodGrid}>
          {getActiveFoodList().map((food, idx) => (
            <FoodTile
              key={food.name}
              food={food}
              index={idx}
              selected={selectedPopularFood === food}
              onPress={() => {
                setSelectedPopularFood(food);
                if (isCustomFood(food)) {
                  setForm(EMPTY_FORM);
                } else {
                  // Strip emojis for database entry
                  setForm(f => ({ ...f, food_item: stripEmoji(food.name), quantity_grams: '', calories: '', notes: '' }));
                }
              }}
            />
          ))}
        </View>

        {selectedPopularFood && (
          <Animated.View key={selectedPopularFood.name} entering={fadeIn(0, 160)} style={{ marginTop: space.md }}>
            {/* Which food the form below is for - stays visible even if
                the grid above no longer lists it (e.g. species switched) */}
            <View
              style={[styles.selectedFoodPill, { backgroundColor: theme.primaryLight, borderColor: theme.primary }]}
              accessible
              accessibilityLabel={`Selected food: ${splitFoodName(selectedPopularFood.name).label}`}
            >
              {isCustomFood(selectedPopularFood) ? (
                <Ionicons name="create-outline" size={14} color={theme.primary} />
              ) : (
                <Text style={styles.selectedFoodEmoji}>{splitFoodName(selectedPopularFood.name).emoji}</Text>
              )}
              <Text style={[type.smallStrong, styles.flexShrink, { color: theme.primary }]} numberOfLines={1}>
                {splitFoodName(selectedPopularFood.name).label}{' '}
              </Text>
            </View>
            {isCustomFood(selectedPopularFood) ? (
              <View>
                <Input
                  label="Food name"
                  placeholder="e.g. Salmon bits"
                  leftIcon="create-outline"
                  value={form.food_item}
                  onChangeText={v => setForm(f => ({ ...f, food_item: v }))}
                />
                <Input
                  label="Amount (grams)"
                  placeholder="e.g. 100"
                  leftIcon="scale-outline"
                  value={form.quantity_grams}
                  onChangeText={v => setForm(f => ({ ...f, quantity_grams: v }))}
                  keyboardType="decimal-pad"
                />
                <Input
                  label="Total calories (kcal)"
                  placeholder="e.g. 180"
                  leftIcon="flame-outline"
                  value={form.calories}
                  onChangeText={v => setForm(f => ({ ...f, calories: v }))}
                  keyboardType="decimal-pad"
                />
              </View>
            ) : (
              <View>
                <Text style={[type.caption, { color: theme.textSecondary, marginBottom: space.sm }]}>
                  {selectedPopularFood.caloriesPer100g} kcal / 100g · P {selectedPopularFood.protein}g · F {selectedPopularFood.fat}g · C {selectedPopularFood.carbs}g
                </Text>
                <Input
                  label={`Amount of ${form.food_item} (grams)`}
                  placeholder="e.g. 150"
                  leftIcon="scale-outline"
                  value={form.quantity_grams}
                  onChangeText={v => setForm(f => ({ ...f, quantity_grams: v }))}
                  keyboardType="decimal-pad"
                />
                <View style={[styles.autoCalcRow, { backgroundColor: theme.pastel.peach.bg, borderRadius: radius.md }]}>
                  <Ionicons name="flame" size={18} color={theme.pastel.peach.fg} />
                  <Text style={[type.smallStrong, styles.flex1, { color: theme.pastel.peach.fg }]}>Calories</Text>
                  <Text style={[type.title, { color: theme.pastel.peach.fg }]}>
                    {formCalories} kcal{' '}
                  </Text>
                </View>
                {formMacros && (
                  <View style={[styles.wrapRow, { marginTop: space.sm }]}>
                    <MacroPill label="Protein" value={formMacros.protein_g} color={theme.primary} />
                    <MacroPill label="Fat" value={formMacros.fat_g} color={theme.warning} />
                    <MacroPill label="Carbs" value={formMacros.carbs_g} color={theme.info} />
                  </View>
                )}
              </View>
            )}

            <Button
              title="Add another food"
              icon="add-circle-outline"
              onPress={addFoodToMeal}
              variant="secondary"
              fullWidth
              style={{ marginTop: space.md }}
            />
          </Animated.View>
        )}

        {/* The meal being built (kept when a food is picked again) */}
        {draftFoods.length > 0 && (
          <Animated.View
            entering={fadeIn(0, 220)}
            layout={layoutMove}
            style={[styles.draftBox, { backgroundColor: theme.surfaceAlt, borderRadius: radius.md }]}
          >
            <View style={styles.rowBetween}>
              <Text style={[type.smallStrong, styles.flex1, { color: theme.text }]}>This meal ({draftFoods.length})</Text>
              <Text style={[type.smallStrong, { color: theme.primary }]}>{draftTotal} kcal{' '}</Text>
            </View>
            {draftFoods.map((item) => (
              <Animated.View
                key={item.id}
                entering={enter()}
                exiting={exitFade()}
                layout={layoutMove}
                style={[styles.draftRow, { backgroundColor: theme.surface, borderRadius: radius.sm }]}
              >
                <Text style={styles.draftEmoji}>{foodEmojiFor(item.food_item)}</Text>
                <View style={styles.flex1}>
                  <Text style={[type.smallStrong, { color: theme.text }]} numberOfLines={1}>{item.food_item}</Text>
                  <Text style={[type.caption, { color: theme.textSecondary }]}>{item.quantity_grams}g</Text>
                </View>
                <Text style={[type.smallStrong, { color: theme.primary }]}>{item.calories} kcal{' '}</Text>
                <IconButton
                  name="close"
                  size="sm"
                  variant="danger"
                  accessibilityLabel={`Remove ${item.food_item}`}
                  onPress={() => removeDraftFood(item.id)}
                />
              </Animated.View>
            ))}
          </Animated.View>
        )}

        {/* Live Recommendation & Comparison */}
        {intakeFeedback && (
          <ToneBanner
            key={intakeFeedback.status}
            status={intakeFeedback.status}
            text={intakeFeedback.text}
            style={{ marginTop: space.md }}
          />
        )}

        {/* Which day the meal was eaten (real pets only; Today is the usual case) */}
        {!isGenericSelected && (draftFoods.length > 0 || selectedPopularFood) && (
          <View style={{ marginTop: space.md }}>
            <Text style={[type.smallStrong, { color: theme.text, marginBottom: space.sm }]}>When was it?</Text>
            <View style={styles.wrapRow}>
              <Chip
                size="sm"
                label="Today"
                selected={mealDay === 'today'}
                disabled={submitting}
                onPress={() => setMealDay('today')}
              />
              <Chip
                size="sm"
                label="Yesterday"
                selected={mealDay === 'yesterday'}
                disabled={submitting}
                onPress={() => setMealDay('yesterday')}
              />
            </View>
          </View>
        )}

        {/* Save button */}
        {!isGenericSelected && (draftFoods.length > 0 || selectedPopularFood) && (
          <Button
            title={saveLabel}
            icon="restaurant-outline"
            onPress={addLog}
            loading={submitting}
            disabled={submitting}
            fullWidth
            style={{ marginTop: space.md }}
          />
        )}

        {/* The calculator can't save: say where meals are saved */}
        {isGenericSelected && hasRealPets && (draftFoods.length > 0 || selectedPopularFood) ? (
          <View style={[styles.infoRow, { marginTop: space.md }]}>
            <Ionicons name="information-circle-outline" size={16} color={theme.textSecondary} />
            <Text style={[type.caption, styles.flex1, { color: theme.textSecondary }]}>
              Pick one of your pets to save this meal.
            </Text>
          </View>
        ) : null}
      </Card>
    </>
  ) : null;

  // ── Recent meals (real pet) ─────────────────────────────────────────────
  const recentMealsSection = isRealSelected && !loadError ? (
    logs.length > 0 ? (
      <>
        <SectionTitle
          title="Recent meals"
          actionLabel="See all"
          onAction={() => navigation.navigate('NutritionLogs', { petId: selectedPet.id, petName: selectedPet.name })}
        />
        <Card padding={4} style={{ marginTop: 0 }}>
          {logs.slice(0, 3).map((l, index) => (
            <AnimatedListItem key={l.id} index={index}>
              {index > 0 ? <Divider inset /> : null}
              <View style={styles.logRow}>
                <View style={[styles.logBubble, { backgroundColor: theme.pastel.peach.bg, borderRadius: radius.md }]}>
                  <Text style={styles.logEmoji}>{foodEmojiFor(l.food_item)}</Text>
                </View>
                <View style={styles.flex1}>
                  <Text style={[type.bodyStrong, { color: theme.text }]} numberOfLines={1}>{l.food_item}</Text>
                  <Text style={[type.caption, { color: theme.textSecondary }]}>{prettyDate(l.log_date)}</Text>
                </View>
                <View style={styles.logRight}>
                  <Text style={[type.smallStrong, { color: theme.primary }]}>{l.calories} kcal{' '}</Text>
                  <Text style={[type.caption, { color: theme.textMuted }]}>{l.quantity_grams}g{' '}</Text>
                </View>
              </View>
            </AnimatedListItem>
          ))}
        </Card>
      </>
    ) : !logsReady ? null : (
      <>
        <SectionTitle title="Recent meals" />
        <EmptyState
          compact
          mascot="bowl"
          tone="peach"
          title="No meals yet"
          message={selectedBreed
            ? 'Add the first meal above. The weekly report starts from that day.'
            : 'Meals can be added for cats and dogs.'}
        />
      </>
    )
  ) : null;

  // ── This week (real pet with meals) ─────────────────────────────────────
  const weekSection = isRealSelected && fullDateRange.length > 0 ? (
    <>
      <SectionTitle title={`This week, ${weekRange}`} />
      <FadeInView index={1}>
        <Card
          style={{ marginTop: 0 }}
          accessibilityLabel={`This week, ${weekRange}. Open the day by day view`}
          onPress={() =>
            navigation.navigate('NutritionWeeklyDetail', {
              fullDateRange,
              dailyCalorieTarget,
              total7DayConsumed,
              target7Day,
              progressPercent7Day,
              rawPercent7Day,
              insight7Day,
              petId: selectedPet?.id,
              petName: selectedPet?.name || '',
              daysTracked,
              missedDays,
              weekNumber,
              weekRange,
            })
          }
        >
          <View style={styles.rowBetween}>
            <Text style={[type.overline, { color: theme.textSecondary }]}>Eaten this week{' '}</Text>
            <DetailsHint />
          </View>

          <View style={[styles.rowBetween, { alignItems: 'flex-end', marginTop: space.xs }]}>
            <Text style={[type.h2, { color: theme.text }]}>
              {total7DayConsumed.toFixed(0)}{' '}
              <Text style={[type.small, { color: theme.textSecondary }]}>/ {target7Day} kcal</Text>{' '}
            </Text>
            <Badge label={`${Math.round(rawPercent7Day)}%`} tone={weekTone} />
          </View>

          <ProgressBar
            value={progressPercent7Day / 100}
            tone={weekTone}
            height={10}
            style={{ marginTop: space.md }}
            accessibilityLabel="This week's calories against the goal"
          />

          <View style={{ marginTop: space.lg }}>
            <WeekBars days={fullDateRange} target={dailyCalorieTarget} />
          </View>

          {/* Tracked / missed / upcoming quick stats */}
          <View style={[styles.statRow, { marginTop: space.lg }]}>
            <MiniStat value={daysTracked} label="Tracked" tone="mint" />
            <MiniStat value={missedDays} label="Missed" tone={missedDays > 0 ? 'butter' : null} />
            {upcomingDays > 0 && <MiniStat value={upcomingDays} label="Upcoming" tone="sky" />}
          </View>

          {/* 7-Day insight banner */}
          {insight7Day && (
            <ToneBanner
              status={insight7Day.status}
              heading={insight7Day.heading}
              text={insight7Day.text}
              style={{ marginTop: space.md }}
            />
          )}

          <View style={styles.tapHint}>
            <Text style={[type.caption, { color: theme.textMuted }]}>Tap to see each day{' '}</Text>
            <Ionicons name="arrow-forward" size={12} color={theme.textMuted} />
          </View>
        </Card>
      </FadeInView>
    </>
  ) : null;

  // ── Daily goal (real pet) ───────────────────────────────────────────────
  const dailyGoalSection = isRealSelected ? (
    selectedBreed ? (
      <FadeInView index={2} style={styles.goalGap}>
        <PlanTargetCard
          title={`${possessive(selectedPet.name)} daily goal`}
          accessibilityLabel={`${possessive(selectedPet.name)} daily goal: ${dailyCalorieTarget} kcal a day. Open how it is worked out`}
          subtitle={
            <>
              Worked out for{' '}
              <Text style={[boldFace, { color: theme.text }]}>{selectedPet.name}</Text> from the pet profile.
            </>
          }
          target={dailyCalorieTarget}
          badges={planInfo ? [
            { label: `${planInfo.weightUsed} kg · ${planInfo.weightSource === 'profile' ? 'profile' : 'breed average'}`, icon: 'scale-outline', tone: 'sky' },
            { label: planInfo.lifeStage, icon: 'leaf-outline', tone: 'mint' },
          ] : null}
          hint={planInfo && planInfo.weightSource !== 'profile'
            ? `Based on the average weight for a ${breedPhrase(selectedBreed)}.`
            : null}
          onPress={() =>
            navigation.navigate('NutritionCaloriePlanDetail', {
              petName: selectedPet?.name || '',
              species: selectedPet?.species || '',
              breedName: selectedBreed?.name || '',
              avgWeight: selectedBreed?.avgWeight || 0,
              weight_kg: getProfileWeight(selectedPet),
              weightUsed: planInfo?.weightUsed ?? null,
              factor: planInfo?.factor ?? selectedBreed?.factor ?? 1.0,
              breedFactor: planInfo?.breedFactor ?? selectedBreed?.factor ?? 1.0,
              lifeStage: planInfo?.lifeStage || '',
              ageYears: planInfo?.ageYears ?? null,
              dailyCalorieTarget: dailyCalorieTarget,
              isGeneric: false,
            })
          }
        />
        {planInfo && planInfo.weightSource !== 'profile' ? (
          <View style={[styles.infoRow, { alignItems: 'center', marginTop: space.sm }]}>
            <Button
              title={`Add ${possessive(selectedPet.name)} weight`}
              size="sm"
              variant="soft"
              icon="scale-outline"
              onPress={openWeightEdit}
            />
          </View>
        ) : null}
      </FadeInView>
    ) : (
      <Card tint="butter" style={styles.goalGap}>
        <View style={styles.infoRow}>
          <Ionicons name="information-circle" size={20} color={theme.pastel.butter.fg} />
          <Text style={[type.small, styles.flex1, { color: theme.text }]}>
            Daily goals and meals work for cats and dogs. Set this pet's species to Cat or Dog in its profile, or try the Calculator.
          </Text>
        </View>
      </Card>
    )
  ) : null;

  // ── Calculator (no pet) ─────────────────────────────────────────────────
  const calculatorSection = isGenericSelected ? (
    <View>
      <SectionTitle title="Calculator" subtitle="Estimate a daily goal for any cat or dog" />
      <Card style={{ marginTop: 0 }}>
        <Text style={[type.smallStrong, { color: theme.text, marginBottom: space.sm }]}>Pick a species</Text>
        <View style={styles.speciesRow}>
          <SpeciesTile
            species="cat"
            label="Cat"
            selected={genericSpecies === 'cat'}
            onPress={() => {
              setGenericSpecies('cat');
              setSelectedBreed(null);
            }}
          />
          <SpeciesTile
            species="dog"
            label="Dog"
            selected={genericSpecies === 'dog'}
            onPress={() => {
              setGenericSpecies('dog');
              setSelectedBreed(null);
            }}
          />
        </View>

        {/* Breed chips for the chosen species */}
        {genericSpecies && (
          <Animated.View key={genericSpecies} entering={fadeIn(0, 160)} style={{ marginTop: space.lg }}>
            <Text style={[type.smallStrong, { color: theme.text, marginBottom: space.sm }]}>Pick a breed</Text>
            <View style={styles.wrapRow}>
              {BREEDS.filter(b => b.type === genericSpecies).map((b) => (
                <Chip
                  key={b.id}
                  size="sm"
                  label={b.name}
                  selected={selectedBreed?.id === b.id}
                  onPress={() => {
                    setSelectedBreed(b);
                    setDailyCalorieTarget(calcDailyTarget(b.avgWeight, b.factor));
                  }}
                />
              ))}
            </View>
            {selectedBreed ? (
              <Text style={[type.caption, { color: theme.textSecondary, marginTop: space.sm }]}>
                Average weight {selectedBreed.avgWeight} kg
              </Text>
            ) : null}
          </Animated.View>
        )}
        {!hasRealPets && !petsError ? addPetRow : null}
      </Card>

      {/* Result card */}
      {genericSpecies && selectedBreed && (
        <Animated.View key={selectedBreed.id} entering={fadeIn(0, 160)} style={{ marginTop: space.md }}>
          <PlanTargetCard
            title="Daily goal estimate"
            accessibilityLabel={`Daily goal estimate: ${dailyCalorieTarget} kcal a day. Open how it is worked out`}
            subtitle={`For an adult ${selectedBreed.name} of average weight.`}
            target={dailyCalorieTarget}
            badges={[{ label: selectedBreed.name, icon: 'paw-outline', tone: 'sky' }]}
            onPress={() =>
              navigation.navigate('NutritionCaloriePlanDetail', {
                petName: 'Calculator',
                species: genericSpecies,
                breedName: selectedBreed.name,
                avgWeight: selectedBreed.avgWeight,
                weight_kg: null,
                weightUsed: selectedBreed.avgWeight,
                factor: selectedBreed.factor,
                breedFactor: selectedBreed.factor,
                lifeStage: 'Adult (assumed)',
                dailyCalorieTarget: dailyCalorieTarget,
                isGeneric: true,
              })
            }
          />
        </Animated.View>
      )}
    </View>
  ) : null;

  return (
    <Screen pattern>
      <ScreenHeader
        title="Nutrition"
        subtitle={isRealSelected ? `Meals for ${selectedPet.name}` : 'Pick a pet or use the calculator'}
      />

      {/* Whose meals? Nothing is picked until the user picks */}
      {!hasSelection ? (
        <Card style={{ marginTop: 0, marginBottom: space.md }}>
          <Text style={[type.title, { color: theme.text, marginBottom: space.md }]} accessibilityRole="header">Whose meals?</Text>
          <View style={styles.wrapRow}>{petChips}</View>
          {!hasRealPets && !petsError ? addPetRow : null}
        </Card>
      ) : (
        <>
          <Text style={[type.overline, { color: theme.textSecondary, marginBottom: space.sm }]}>Whose meals?</Text>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            keyboardShouldPersistTaps="handled"
            style={{ flexGrow: 0, marginHorizontal: -space.screen, marginBottom: space.md }}
            contentContainerStyle={{ paddingHorizontal: space.screen, paddingVertical: space.xs, gap: space.sm }}
          >
            {petChips}
          </ScrollView>
        </>
      )}

      {petsError ? (
        <ErrorState
          compact
          message={petsError}
          onRetry={reloadPets}
          retrying={petsRetrying}
          style={{ marginTop: 0, marginBottom: space.md }}
        />
      ) : null}

      {/* Dynamic Content Area */}
      {!hasSelection ? null : isPetLoading ? (
        <Card style={{ marginVertical: space.lg, paddingVertical: space.xxxl, alignItems: 'center' }}>
          <PawLoader label={`Loading ${possessive(selectedPet.name)} meals…`} />
        </Card>
      ) : isGenericSelected ? (
        <>
          {calculatorSection}
          {addMealSection}
        </>
      ) : (
        <>
          {/* Load error - keeps the rest of the screen usable */}
          {loadError ? (
            <ErrorState
              compact
              message={loadError}
              onRetry={() => loadPetData(selectedPet.id, { forceRefresh: true })}
              style={{ marginTop: 0, marginBottom: space.md }}
            />
          ) : null}

          {/* Today's ring - logged kcal + the meal being built */}
          {selectedBreed && !loadError ? (
            <FadeInView>
              <TodayCard
                consumed={todayConsumed}
                incoming={isYesterdayMeal ? 0 : mealIncoming}
                target={dailyCalorieTarget}
                petName={selectedPet.name}
                burst={burst}
                onBurstDone={() => setBurst(0)}
              />
            </FadeInView>
          ) : null}

          {addMealSection}
          {recentMealsSection}
          {weekSection}
          {dailyGoalSection}
        </>
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  flex1: { flex: 1 },
  flexShrink: { flexShrink: 1 },
  rowBetween: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 12 },
  wrapRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  infoRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  tapHint: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 4, marginTop: 14 },
  goalGap: { marginTop: 20 },

  /* Pet chips */
  petChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 6,
    paddingLeft: 6,
    paddingRight: 14,
    borderRadius: 999,
    borderWidth: 1.5,
  },
  petBubble: { width: 28, height: 28, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
  petEmoji: { fontSize: 15 },

  /* Today ring */
  todayRow: { flexDirection: 'row', alignItems: 'center', gap: 16 },
  ringNumber: { textAlign: 'center' },
  ringWrap: { alignItems: 'center', justifyContent: 'center' },
  ringEmoji: { fontSize: 16, marginBottom: -2 },
  todayInfo: { flex: 1 },
  legendRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 4 },
  legendDot: { width: 8, height: 8, borderRadius: 4 },

  /* Week bars */
  barsRow: { flexDirection: 'row', justifyContent: 'space-between', gap: 6 },
  barTrack: { flex: 1, alignItems: 'center', justifyContent: 'flex-end' },
  bar: { width: '62%', maxWidth: 22, borderRadius: 7 },
  barStub: { width: 16, height: 6, borderRadius: 3 },
  barLabel: { flex: 1, textAlign: 'center', marginTop: 6 },
  goalLine: { position: 'absolute', left: 0, right: 0, flexDirection: 'row', justifyContent: 'space-between' },
  goalDash: { width: 6, height: 1.5, borderRadius: 1 },
  statRow: { flexDirection: 'row', gap: 10 },
  miniStat: { flex: 1, borderRadius: 14, paddingVertical: 8, alignItems: 'center' },

  /* Banners */
  banner: { flexDirection: 'row', alignItems: 'flex-start', gap: 10, borderWidth: 1, padding: 12 },
  bannerIcon: { width: 28, height: 28, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
  detailsPill: { flexDirection: 'row', alignItems: 'center', gap: 2, paddingVertical: 3, paddingLeft: 10, paddingRight: 7, borderRadius: 999 },

  /* Plan card */
  planHeader: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  iconBubble: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center' },
  targetBanner: { alignItems: 'center', paddingVertical: 18, paddingHorizontal: 12, marginTop: 14 },

  /* Generic calculator */
  speciesRow: { flexDirection: 'row', gap: 12 },
  speciesTile: { flex: 1, alignItems: 'center', paddingVertical: 14, borderWidth: 1.5, gap: 2 },
  speciesFace: { marginBottom: 2 },
  tileCheck: {
    position: 'absolute',
    top: 6,
    right: 6,
    width: 18,
    height: 18,
    borderRadius: 9,
    alignItems: 'center',
    justifyContent: 'center',
  },

  /* Food grid */
  foodGrid: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', rowGap: 10 },
  foodCell: { width: '48.5%' },
  // Stacked (bubble above text) so labels and kcal get the full tile width on narrow phones
  foodTile: { flexGrow: 1, alignItems: 'center', gap: 6, paddingTop: 10, paddingBottom: 9, paddingHorizontal: 6, borderWidth: 1.5 },
  foodText: { alignSelf: 'stretch', alignItems: 'center' },
  centerText: { textAlign: 'center' },
  selectedFoodPill: { flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', maxWidth: '100%', gap: 6, paddingVertical: 5, paddingHorizontal: 12, borderRadius: 999, borderWidth: 1, marginBottom: 10 },
  selectedFoodEmoji: { fontSize: 15 },
  foodBubble: { width: 36, height: 36, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  foodEmoji: { fontSize: 19 },
  autoCalcRow: { flexDirection: 'row', alignItems: 'center', gap: 8, padding: 12, marginTop: 4 },
  macroPill: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingVertical: 4, paddingHorizontal: 10, borderRadius: 999 },

  /* Draft meal */
  draftBox: { padding: 12, marginTop: 14, gap: 8 },
  draftRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 8, paddingHorizontal: 10 },
  draftEmoji: { fontSize: 20 },

  /* Recent logs */
  logRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 10, paddingHorizontal: 10 },
  logBubble: { width: 42, height: 42, alignItems: 'center', justifyContent: 'center' },
  logEmoji: { fontSize: 20 },
  logRight: { alignItems: 'flex-end' },
});
