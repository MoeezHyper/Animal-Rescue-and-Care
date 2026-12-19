import React, { useState, useEffect, useCallback, useDeferredValue, useMemo, useRef } from 'react';
import { View, Text, StyleSheet, ScrollView, Alert } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { Ionicons } from '@expo/vector-icons';
import { useTheme } from '../context/ThemeContext';
import { nutritionApi } from '../api/index';
import { getCachedLogs, invalidateCache, setCachedLogs } from '../utils/nutritionCache';
import { getErrorMessage } from '../api/axiosClient';
import {
  Screen,
  ScreenHeader,
  SectionTitle,
  Card,
  Input,
  Chip,
  IconButton,
  StatCard,
  EmptyState,
  SkeletonList,
  PawSpinner,
  AnimatedPressable,
  AnimatedListItem,
  usePressScale,
  exitFade,
  layoutMove,
  useToast,
} from '../ui';
import { possessive } from './ai/checks';

const SORT_OPTIONS = [
  { key: 'newest', label: 'Newest' },
  { key: 'oldest', label: 'Oldest' },
  { key: 'highest_calories', label: 'Most kcal' },
  { key: 'lowest_calories', label: 'Least kcal' },
];

// Optional time filter: tap a selected chip again to go back to all time ('all').
const DATE_FILTERS = [
  { key: 'today', label: 'Today' },
  { key: '7days', label: 'Last 7 days' },
  { key: '30days', label: 'Last 30 days' },
];

/** Number formatting that tolerates null / numeric strings ("165.00" → "165"). */
const toNum = (v) => {
  const n = parseFloat(v);
  return Number.isFinite(n) ? n : 0;
};
const formatNum = (v) => String(Math.round(toNum(v) * 10) / 10);

// ── Display helpers ──────────────────────────────────────────────────────

/** A cute emoji for a logged food name (display only). */
const foodEmojiFor = (foodName) => {
  const n = (foodName || '').toLowerCase();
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

/** "Today", "Yesterday" or "Mon, 3 Dec" (year added when it isn't this year). */
const prettyDate = (ymd) => {
  const [y, m, d] = String(ymd || '').split('-').map(Number);
  if (!y || !m || !d) return ymd || '';
  const date = new Date(y, m - 1, d);
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const diff = Math.round((today - date) / (1000 * 60 * 60 * 24));
  if (diff === 0) return 'Today';
  if (diff === 1) return 'Yesterday';
  const year = y !== today.getFullYear() ? ` ${y}` : '';
  return `${DAY_SHORT[date.getDay()]}, ${d} ${MONTH_SHORT[m - 1]}${year}`;
};

/** Small red "Delete" pill with press feedback; shows a paw spinner while busy. */
function DeleteChip({ onPress, busy, disabled, foodName }) {
  const { theme, type } = useTheme();
  const { animatedStyle, handlers } = usePressScale(0.96, disabled);
  return (
    <AnimatedPressable
      onPress={onPress}
      disabled={disabled}
      {...handlers}
      hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
      accessibilityRole="button"
      accessibilityLabel={`Delete ${foodName}`}
      accessibilityState={{ disabled, busy }}
      style={[styles.deleteChip, { backgroundColor: theme.errorSoft, opacity: disabled && !busy ? 0.5 : 1 }, animatedStyle]}
    >
      {busy ? (
        <PawSpinner size={13} color={theme.error} />
      ) : (
        <Ionicons name="trash-outline" size={13} color={theme.error} />
      )}
      <Text style={[type.caption, { color: theme.error }]}>Delete{' '}</Text>
    </AnimatedPressable>
  );
}

export default function NutritionLogsScreen({ navigation, route }) {
  const { theme, type, space, radius } = useTheme();
  const { petId, petName } = route.params || {};
  const toast = useToast();

  const [logs, setLogs] = useState([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [dateFilter, setDateFilter] = useState('all');
  const [sortBy, setSortBy] = useState('newest');
  const [error, setError] = useState(null);
  const [deletingId, setDeletingId] = useState(null);
  // Brief window after a delete lands, so the remaining cards can glide into
  // place. Layout/exit animations run only around deletes - never on
  // search, filter or sort changes, which can touch every card.
  const [settlingDelete, setSettlingDelete] = useState(false);
  useEffect(() => {
    if (!settlingDelete) return undefined;
    const t = setTimeout(() => setSettlingDelete(false), 600);
    return () => clearTimeout(t);
  }, [settlingDelete]);
  const animateRemoval = !!deletingId || settlingDelete;

  // The virtual 'generic' tracker has no stored history - never query it
  const hasRealPet = !!petId && petId !== 'generic';
  const mountedRef = useRef(true);
  const deletingRef = useRef(false);
  // Set once logs for this pet are on screen: later focus reloads refresh
  // in place instead of blanking the list behind a spinner.
  const hasLoadedRef = useRef(false);
  // Typing in the search box stays responsive; the (possibly long) filtered
  // list re-renders at lower priority.
  const deferredQuery = useDeferredValue(searchQuery);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  useFocusEffect(
    useCallback(() => {
      if (hasRealPet) {
        loadLogs({ showSpinner: !hasLoadedRef.current });
      } else {
        setLoading(false);
      }
    }, [petId])
  );

  const loadLogs = async ({ showSpinner = true } = {}) => {
    if (!hasRealPet) return;
    try {
      if (showSpinner) {
        // Same data the tracker screen caches: show it instantly if fresh.
        const cached = await getCachedLogs(petId);
        if (!mountedRef.current) return;
        if (Array.isArray(cached)) {
          setLogs(cached);
          setError(null);
          setLoading(false);
          hasLoadedRef.current = true;
        } else {
          setLoading(true);
        }
      }
      const res = await nutritionApi.getLogs(petId);
      const fresh = res.data.logs || [];
      setCachedLogs(petId, fresh);
      if (!mountedRef.current) return;
      setLogs(fresh);
      setError(null);
      hasLoadedRef.current = true;
    } catch (e) {
      console.log('Error loading logs:', e);
      if (mountedRef.current) {
        setError(getErrorMessage(e, "Couldn't load meals. Check your connection and try again."));
      }
    } finally {
      if (mountedRef.current) setLoading(false);
    }
  };

  const onRefresh = async () => {
    setRefreshing(true);
    try {
      await loadLogs({ showSpinner: false });
    } finally {
      if (mountedRef.current) setRefreshing(false);
    }
  };

  const deleteLog = (log) => {
    if (deletingId || deletingRef.current) return;
    Alert.alert(
      'Delete this meal?',
      `${log.food_item} (${formatNum(log.calories)} kcal) from ${prettyDate(log.log_date)}`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete',
          style: 'destructive',
          onPress: async () => {
            if (deletingRef.current) return;
            deletingRef.current = true;
            setDeletingId(log.id);
            try {
              await nutritionApi.deleteLog(log.id);
              // Drop the tracker screen's cached copy so it refetches on focus
              await invalidateCache(petId);
              if (mountedRef.current) {
                setLogs(prev => prev.filter(l => l.id !== log.id));
                setSettlingDelete(true);
              }
              toast.success('Meal deleted');
            } catch (e) {
              Alert.alert("Couldn't delete this meal", getErrorMessage(e, 'Check your connection and try again.'));
            } finally {
              deletingRef.current = false;
              if (mountedRef.current) setDeletingId(null);
            }
          },
        },
      ]
    );
  };

  const getFilteredAndSortedLogs = useMemo(() => {
    let result = [...logs];

    // 1. Text Search Filter
    if (deferredQuery.trim().length > 0) {
      const q = deferredQuery.trim().toLowerCase();
      result = result.filter(
        (log) =>
          log.food_item?.toLowerCase().includes(q) ||
          log.notes?.toLowerCase().includes(q)
      );
    }

    // 2. Date Filter
    if (dateFilter !== 'all') {
      const today = new Date();
      today.setHours(0, 0, 0, 0);

      result = result.filter((log) => {
        if (!log.log_date) return false;
        
        // Suppress timezone shifts by parsing YYYY-MM-DD local style
        const [year, month, day] = log.log_date.split('-').map(Number);
        const logDate = new Date(year, month - 1, day);
        logDate.setHours(0, 0, 0, 0);
        
        const diffTime = today - logDate;
        // Math.round absorbs the 1-hour shift on DST-change days
        const diffDays = Math.round(diffTime / (1000 * 60 * 60 * 24));

        // "Last N days" includes today, so it spans diffDays 0 … N-1
        if (dateFilter === 'today') {
          return diffDays === 0;
        } else if (dateFilter === '7days') {
          return diffDays >= 0 && diffDays <= 6;
        } else if (dateFilter === '30days') {
          return diffDays >= 0 && diffDays <= 29;
        }
        return true;
      });
    }

    // 3. Sorting
    // YYYY-MM-DD and ISO timestamps sort correctly as strings; created_at breaks same-day ties
    const byDate = (a, b) =>
      (a.log_date || '').localeCompare(b.log_date || '') ||
      (a.created_at || '').localeCompare(b.created_at || '');
    result.sort((a, b) => {
      if (sortBy === 'newest') {
        return byDate(b, a);
      } else if (sortBy === 'oldest') {
        return byDate(a, b);
      } else if (sortBy === 'highest_calories') {
        return toNum(b.calories) - toNum(a.calories);
      } else if (sortBy === 'lowest_calories') {
        return toNum(a.calories) - toNum(b.calories);
      }
      return 0;
    });

    return result;
  }, [logs, deferredQuery, dateFilter, sortBy]);

  const totalCaloriesFiltered = useMemo(() => {
    return Math.round(getFilteredAndSortedLogs.reduce((sum, item) => sum + toNum(item.calories), 0));
  }, [getFilteredAndSortedLogs]);

  const hasFilters = searchQuery.trim().length > 0 || dateFilter !== 'all';
  const clearFilters = () => {
    setSearchQuery('');
    setDateFilter('all');
  };

  const bleed = { flexGrow: 0, marginHorizontal: -space.screen };
  const bleedPad = { paddingHorizontal: space.screen, gap: 8, paddingBottom: 10 };

  return (
    <Screen refreshing={refreshing} onRefresh={onRefresh}>
      {/* Header */}
      <ScreenHeader
        title={`${possessive(petName)} meals`}
        subtitle="Every meal you saved"
      />

      {/* Search Input */}
      <Input
        placeholder="Search meals"
        leftIcon="search"
        value={searchQuery}
        onChangeText={setSearchQuery}
        returnKeyType="search"
        rightIcon={searchQuery.length > 0 ? (
          <IconButton
            name="close"
            size="sm"
            variant="ghost"
            color={theme.textSecondary}
            accessibilityLabel="Clear search"
            onPress={() => setSearchQuery('')}
          />
        ) : undefined}
      />

      {/* Row 1: sort order (one always selected). */}
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        style={bleed}
        contentContainerStyle={bleedPad}
      >
        {SORT_OPTIONS.map((opt) => (
          <Chip
            key={opt.key}
            size="sm"
            label={opt.label}
            selected={sortBy === opt.key}
            onPress={() => setSortBy(opt.key)}
            accessibilityLabel={`Sort: ${opt.label}`}
          />
        ))}
      </ScrollView>

      {/* Row 2: optional time filter; tap again to clear. */}
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        style={bleed}
        contentContainerStyle={[bleedPad, styles.filterRow2]}
      >
        {DATE_FILTERS.map((opt) => (
          <Chip
            key={opt.key}
            size="sm"
            label={opt.label}
            tone="peach"
            selected={dateFilter === opt.key}
            onPress={() => setDateFilter(dateFilter === opt.key ? 'all' : opt.key)}
            accessibilityLabel={`Time: ${opt.label}`}
          />
        ))}
      </ScrollView>
      <Text style={[type.caption, styles.filterLabel, { color: theme.textSecondary }]}>Tap a date filter again to clear it</Text>

      {/* Summary tiles for the current list */}
      {getFilteredAndSortedLogs.length > 0 && (
        <View style={[styles.statRow, { marginTop: space.sm }]}>
          <StatCard
            index={0}
            value={getFilteredAndSortedLogs.length}
            label="Meals shown"
            emoji="🍽️"
            tone="peach"
          />
          <StatCard
            index={1}
            value={`${totalCaloriesFiltered} kcal`}
            label="Calories"
            icon="flame"
            tone="mint"
          />
        </View>
      )}

      {/* Logs List */}
      <SectionTitle
        title="Meals"
        subtitle={!loading && hasRealPet && logs.length > 0
          ? `${getFilteredAndSortedLogs.length} of ${logs.length} meals`
          : undefined}
      />
      {loading ? (
        <SkeletonList count={4} />
      ) : !hasRealPet ? (
        <EmptyState
          mascot="cat"
          title="No pet picked"
          message="Meals are saved for each of your pets. Pick one on the Nutrition page."
          action={{ label: 'Pick a pet', variant: 'outline', onPress: () => navigation.goBack() }}
        />
      ) : error && logs.length === 0 ? (
        <EmptyState
          mascot="oops"
          tone="rose"
          title="Couldn't load meals"
          message={error}
          action={{ label: 'Try again', icon: 'refresh', variant: 'outline', onPress: () => loadLogs() }}
        />
      ) : getFilteredAndSortedLogs.length === 0 ? (
        <EmptyState
          mascot="bowl"
          tone="peach"
          title={logs.length === 0 ? 'No meals yet' : 'No matching meals'}
          message={logs.length === 0
            ? `Meals you add for ${petName || 'your pet'} show up here.`
            : 'Nothing matches this search or date.'}
          action={logs.length === 0
            ? { label: 'Add a meal', variant: 'outline', onPress: () => navigation.goBack() }
            : { label: 'Clear filters', variant: 'outline', onPress: clearFilters }}
        />
      ) : (
        getFilteredAndSortedLogs.map((log, i) => {
          const hasMacros = log.protein_g != null || log.fat_g != null || log.carbs_g != null;
          return (
            <AnimatedListItem
              key={log.id}
              index={i}
              animate={!hasFilters}
              exiting={animateRemoval ? exitFade() : undefined}
              layout={animateRemoval ? layoutMove : undefined}
            >
              <Card style={styles.logCard}>
                <View style={[styles.logBubble, { backgroundColor: theme.pastel.peach.bg, borderRadius: radius.md }]}>
                  <Text style={styles.logEmoji}>{foodEmojiFor(log.food_item)}</Text>
                </View>

                <View style={styles.flex1}>
                  <Text style={[type.title, { color: theme.text }]} numberOfLines={2}>{log.food_item}</Text>
                  <View style={styles.metaRow}>
                    <Ionicons name="calendar-outline" size={12} color={theme.textMuted} />
                    <Text style={[type.caption, styles.flex1, { color: theme.textSecondary }]}>
                      {prettyDate(log.log_date)} · {formatNum(log.quantity_grams)}g
                    </Text>
                  </View>
                  {hasMacros ? (
                    <View style={styles.macroRow}>
                      <View style={[styles.macroPill, { backgroundColor: theme.surfaceAlt }]}>
                        <View style={[styles.macroDot, { backgroundColor: theme.primary }]} />
                        <Text style={[type.caption, { color: theme.text }]}>P {formatNum(log.protein_g)}g{' '}</Text>
                      </View>
                      <View style={[styles.macroPill, { backgroundColor: theme.surfaceAlt }]}>
                        <View style={[styles.macroDot, { backgroundColor: theme.warning }]} />
                        <Text style={[type.caption, { color: theme.text }]}>F {formatNum(log.fat_g)}g{' '}</Text>
                      </View>
                      <View style={[styles.macroPill, { backgroundColor: theme.surfaceAlt }]}>
                        <View style={[styles.macroDot, { backgroundColor: theme.info }]} />
                        <Text style={[type.caption, { color: theme.text }]}>C {formatNum(log.carbs_g)}g{' '}</Text>
                      </View>
                    </View>
                  ) : null}
                  {log.notes ? (
                    <Text style={[type.small, styles.notes, { color: theme.textSecondary }]}>{log.notes}</Text>
                  ) : null}
                </View>

                <View style={styles.logRight}>
                  <Text style={[type.title, { color: theme.primary }]}>{formatNum(log.calories)}{' '}</Text>
                  <Text style={[type.caption, { color: theme.textMuted, marginTop: -2 }]}>kcal{' '}</Text>
                  <DeleteChip
                    foodName={log.food_item}
                    onPress={() => deleteLog(log)}
                    busy={deletingId === log.id}
                    disabled={!!deletingId}
                  />
                </View>
              </Card>
            </AnimatedListItem>
          );
        })
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  flex1: { flex: 1 },
  filterLabel: { marginTop: -4, marginBottom: 4 },
  filterRow2: { alignItems: 'center' },
  statRow: { flexDirection: 'row', gap: 12 },

  logCard: { flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
  logBubble: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  logEmoji: { fontSize: 22 },
  metaRow: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 2 },
  macroRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 8 },
  macroPill: { flexDirection: 'row', alignItems: 'center', gap: 5, paddingVertical: 2, paddingHorizontal: 8, borderRadius: 999 },
  macroDot: { width: 6, height: 6, borderRadius: 3 },
  notes: { fontStyle: 'italic', marginTop: 6 },
  logRight: { alignItems: 'flex-end' },
  deleteChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    marginTop: 8,
    paddingVertical: 4,
    paddingHorizontal: 9,
    borderRadius: 999,
    minHeight: 26,
  },
});
