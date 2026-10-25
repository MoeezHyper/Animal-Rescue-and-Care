import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  TextInput,
  TouchableOpacity,
  ActivityIndicator,
  RefreshControl,
  SafeAreaView,
  Alert,
} from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { useTheme } from '../context/ThemeContext';
import { nutritionApi } from '../api/index';
import { invalidateCache } from '../utils/nutritionCache';
import { Card } from '../components/Card';

const SORT_OPTIONS = [
  { key: 'newest', label: 'Newest First' },
  { key: 'oldest', label: 'Oldest First' },
  { key: 'highest_calories', label: 'High Cal' },
  { key: 'lowest_calories', label: 'Low Cal' },
];

const DATE_FILTERS = [
  { key: 'all', label: 'All Time' },
  { key: 'today', label: 'Today' },
  { key: '7days', label: 'Last 7 Days' },
  { key: '30days', label: 'Last 30 Days' },
];

/** Number formatting that tolerates null / numeric strings ("165.00" → "165"). */
const toNum = (v) => {
  const n = parseFloat(v);
  return Number.isFinite(n) ? n : 0;
};
const formatNum = (v) => String(Math.round(toNum(v) * 10) / 10);

const SearchIcon = ({ color }) => (
  <View style={{ width: 16, height: 16, marginRight: 8, position: 'relative' }}>
    <View style={{
      width: 11,
      height: 11,
      borderRadius: 5.5,
      borderWidth: 2,
      borderColor: color,
      position: 'absolute',
      top: 0,
      left: 0,
    }} />
    <View style={{
      width: 2,
      height: 6,
      backgroundColor: color,
      position: 'absolute',
      bottom: 0.5,
      right: 0.5,
      transform: [{ rotate: '-45deg' }],
    }} />
  </View>
);

export default function NutritionLogsScreen({ navigation, route }) {
  const { theme } = useTheme();
  const { petId, petName } = route.params || {};

  const [logs, setLogs] = useState([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [dateFilter, setDateFilter] = useState('all');
  const [sortBy, setSortBy] = useState('newest');
  const [error, setError] = useState(null);
  const [deletingId, setDeletingId] = useState(null);

  // The virtual 'generic' tracker has no stored history — never query it
  const hasRealPet = !!petId && petId !== 'generic';
  const mountedRef = useRef(true);
  useEffect(() => () => { mountedRef.current = false; }, []);

  useFocusEffect(
    useCallback(() => {
      if (hasRealPet) {
        loadLogs();
      } else {
        setLoading(false);
      }
    }, [petId])
  );

  const loadLogs = async ({ showSpinner = true } = {}) => {
    if (!hasRealPet) return;
    try {
      if (showSpinner) setLoading(true);
      const res = await nutritionApi.getLogs(petId);
      if (!mountedRef.current) return;
      setLogs(res.data.logs || []);
      setError(null);
    } catch (e) {
      console.log('Error loading logs:', e);
      if (mountedRef.current) {
        setError(e.response?.data?.message || 'Could not load meal history. Pull down to retry.');
      }
    } finally {
      if (mountedRef.current) setLoading(false);
    }
  };

  const onRefresh = async () => {
    setRefreshing(true);
    await loadLogs({ showSpinner: false });
    if (mountedRef.current) setRefreshing(false);
  };

  const deleteLog = (log) => {
    if (deletingId) return;
    Alert.alert(
      'Delete Entry',
      `Remove "${log.food_item}" (${formatNum(log.calories)} kcal) logged on ${log.log_date}?`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete',
          style: 'destructive',
          onPress: async () => {
            setDeletingId(log.id);
            try {
              await nutritionApi.deleteLog(log.id);
              // Drop the tracker screen's cached copy so it refetches on focus
              await invalidateCache(petId);
              if (mountedRef.current) setLogs(prev => prev.filter(l => l.id !== log.id));
            } catch (e) {
              Alert.alert('Error', e.response?.data?.message || e.message);
            } finally {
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
    if (searchQuery.trim().length > 0) {
      const q = searchQuery.trim().toLowerCase();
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
  }, [logs, searchQuery, dateFilter, sortBy]);

  const totalCaloriesFiltered = useMemo(() => {
    return Math.round(getFilteredAndSortedLogs.reduce((sum, item) => sum + toNum(item.calories), 0));
  }, [getFilteredAndSortedLogs]);

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: theme.background }}>
      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={styles.container}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={onRefresh}
            tintColor={theme.primary}
          />
        }
        keyboardShouldPersistTaps="handled"
      >
        {/* Back navigation */}
        <TouchableOpacity onPress={() => navigation.goBack()}>
          <Text style={[styles.back, { color: theme.primary }]}>← Back</Text>
        </TouchableOpacity>

        {/* Header */}
        <View style={styles.header}>
          <Text style={[styles.title, { color: theme.text }]}>🥗 Nutrition History</Text>
          <Text style={[styles.subtitle, { color: theme.textSecondary }]}>
            Viewing all logged meals for <Text style={{ fontWeight: '700', color: theme.text }}>{petName}</Text>
          </Text>
        </View>

        {/* Search Input */}
        <View style={[styles.searchContainer, { backgroundColor: theme.card, borderColor: theme.border }]}>
          <SearchIcon color={theme.textSecondary} />
          <TextInput
            placeholder="Search food item..."
            placeholderTextColor={theme.textSecondary}
            value={searchQuery}
            onChangeText={setSearchQuery}
            style={[styles.searchInput, { color: theme.text }]}
          />
          {searchQuery.length > 0 && (
            <TouchableOpacity onPress={() => setSearchQuery('')} style={styles.clearBtn}>
              <Text style={{ color: theme.textSecondary, fontSize: 12, fontWeight: '700' }}>✕</Text>
            </TouchableOpacity>
          )}
        </View>

        {/* Date Filter Selection */}
        <Text style={[styles.filterLabel, { color: theme.textSecondary }]}>Filter by Time</Text>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.chipScroll}>
          {DATE_FILTERS.map((opt) => {
            const isSelected = dateFilter === opt.key;
            return (
              <TouchableOpacity
                key={opt.key}
                onPress={() => setDateFilter(opt.key)}
                style={[
                  styles.filterChip,
                  {
                    backgroundColor: isSelected ? theme.primary : theme.card,
                    borderColor: isSelected ? theme.primary : theme.border,
                  },
                ]}
              >
                <Text style={[styles.chipText, { color: isSelected ? '#fff' : theme.textSecondary }]}>
                  {opt.label}
                </Text>
              </TouchableOpacity>
            );
          })}
        </ScrollView>

        {/* Sort Selection */}
        <Text style={[styles.filterLabel, { color: theme.textSecondary }]}>Sort Meals</Text>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.chipScroll}>
          {SORT_OPTIONS.map((opt) => {
            const isSelected = sortBy === opt.key;
            return (
              <TouchableOpacity
                key={opt.key}
                onPress={() => setSortBy(opt.key)}
                style={[
                  styles.filterChip,
                  {
                    backgroundColor: isSelected ? theme.primary : theme.card,
                    borderColor: isSelected ? theme.primary : theme.border,
                  },
                ]}
              >
                <Text style={[styles.chipText, { color: isSelected ? '#fff' : theme.textSecondary }]}>
                  {opt.label}
                </Text>
              </TouchableOpacity>
            );
          })}
        </ScrollView>

        {/* Summary Card for current list */}
        {getFilteredAndSortedLogs.length > 0 && (
          <Card style={[styles.summaryCard, { borderColor: theme.primary }]}>
            <View style={styles.summaryRow}>
              <View>
                <Text style={[styles.summaryLabel, { color: theme.textSecondary }]}>Total Meals Shown</Text>
                <Text style={[styles.summaryVal, { color: theme.text }]}>{getFilteredAndSortedLogs.length}</Text>
              </View>
              <View style={{ alignItems: 'flex-end' }}>
                <Text style={[styles.summaryLabel, { color: theme.textSecondary }]}>Total Energy</Text>
                <Text style={[styles.summaryVal, { color: theme.primary }]}>{totalCaloriesFiltered} kcal</Text>
              </View>
            </View>
          </Card>
        )}

        {/* Logs List */}
        <Text style={[styles.sectionTitle, { color: theme.text }]}>Meal Records</Text>
        {loading ? (
          <View style={{ marginVertical: 40, alignItems: 'center' }}>
            <ActivityIndicator size="large" color={theme.primary} />
            <Text style={{ marginTop: 12, color: theme.textSecondary }}>Fetching historical meals...</Text>
          </View>
        ) : !hasRealPet ? (
          <Card style={styles.emptyCard}>
            <Text style={styles.emptyEmoji}>🐾</Text>
            <Text style={[styles.emptyTitle, { color: theme.text }]}>No pet selected</Text>
            <Text style={[styles.emptyText, { color: theme.textSecondary }]}>
              Meal history is stored per registered pet. Go back and pick one of your pets.
            </Text>
          </Card>
        ) : error && logs.length === 0 ? (
          <Card style={styles.emptyCard}>
            <Text style={styles.emptyEmoji}>⚠️</Text>
            <Text style={[styles.emptyTitle, { color: theme.text }]}>Couldn't load meals</Text>
            <Text style={[styles.emptyText, { color: theme.textSecondary, marginBottom: 12 }]}>{error}</Text>
            <TouchableOpacity onPress={() => loadLogs()}>
              <Text style={{ color: theme.primary, fontWeight: '700' }}>Try again</Text>
            </TouchableOpacity>
          </Card>
        ) : getFilteredAndSortedLogs.length === 0 ? (
          <Card style={styles.emptyCard}>
            <Text style={styles.emptyEmoji}>🍽️</Text>
            <Text style={[styles.emptyTitle, { color: theme.text }]}>
              {logs.length === 0 ? 'No meals logged yet' : 'No matching food logs'}
            </Text>
            <Text style={[styles.emptyText, { color: theme.textSecondary }]}>
              {logs.length === 0
                ? 'Meals you log on the Nutrition Tracking screen will appear here.'
                : 'No nutrition tracking items were found with your current filters. Try resetting the filters or typing a different search query.'}
            </Text>
          </Card>
        ) : (
          getFilteredAndSortedLogs.map((log) => (
            <Card key={log.id} style={styles.logCard}>
              <View style={{ flex: 1 }}>
                <Text style={[styles.logDate, { color: theme.textSecondary }]}>{log.log_date}</Text>
                <Text style={[styles.logFood, { color: theme.text }]}>{log.food_item}</Text>
                {log.protein_g != null || log.fat_g != null || log.carbs_g != null ? (
                  <Text style={[styles.logNotes, { color: theme.textSecondary, fontStyle: 'normal' }]}>
                    P {formatNum(log.protein_g)}g · F {formatNum(log.fat_g)}g · C {formatNum(log.carbs_g)}g
                  </Text>
                ) : null}
                {log.notes ? (
                  <Text style={[styles.logNotes, { color: theme.textSecondary }]}>{log.notes}</Text>
                ) : null}
              </View>
              <View style={{ alignItems: 'flex-end' }}>
                <Text style={[styles.logCal, { color: theme.primary }]}>{formatNum(log.calories)} kcal</Text>
                <Text style={[styles.logQty, { color: theme.textSecondary }]}>{formatNum(log.quantity_grams)}g</Text>
                <TouchableOpacity
                  onPress={() => deleteLog(log)}
                  disabled={!!deletingId}
                  style={styles.deleteBtn}
                  hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                >
                  {deletingId === log.id ? (
                    <ActivityIndicator size="small" color="#ef4444" />
                  ) : (
                    <Text style={styles.deleteText}>Delete</Text>
                  )}
                </TouchableOpacity>
              </View>
            </Card>
          ))
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { padding: 20, paddingTop: 60, paddingBottom: 40 },
  back: { fontSize: 15, fontWeight: '600', marginBottom: 16 },
  header: { marginBottom: 20 },
  title: { fontSize: 24, fontWeight: '800', marginBottom: 6 },
  subtitle: { fontSize: 13, lineHeight: 18 },
  
  searchContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1.5,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    marginBottom: 20,
  },
  searchInput: {
    flex: 1,
    fontSize: 14,
    paddingVertical: 0,
  },
  clearBtn: {
    padding: 6,
  },
  
  filterLabel: {
    fontSize: 11,
    fontWeight: '800',
    textTransform: 'uppercase',
    letterSpacing: 0.5,
    marginBottom: 8,
  },
  chipScroll: {
    flexDirection: 'row',
    marginBottom: 16,
  },
  filterChip: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 20,
    borderWidth: 1.5,
    marginRight: 8,
  },
  chipText: {
    fontSize: 12,
    fontWeight: '700',
  },
  
  summaryCard: {
    borderWidth: 1.5,
    marginVertical: 16,
  },
  summaryRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  summaryLabel: {
    fontSize: 10,
    fontWeight: '700',
    textTransform: 'uppercase',
    letterSpacing: 0.5,
    marginBottom: 4,
  },
  summaryVal: {
    fontSize: 20,
    fontWeight: '900',
  },
  
  sectionTitle: {
    fontSize: 16,
    fontWeight: '700',
    marginBottom: 12,
    marginTop: 8,
  },
  logCard: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 8,
  },
  logDate: {
    fontSize: 10,
    fontWeight: '600',
    marginBottom: 2,
  },
  logFood: {
    fontSize: 14,
    fontWeight: '700',
  },
  logNotes: {
    fontSize: 12,
    fontStyle: 'italic',
    marginTop: 2,
  },
  logCal: {
    fontSize: 14,
    fontWeight: '800',
  },
  logQty: {
    fontSize: 12,
    fontWeight: '600',
  },
  deleteBtn: {
    marginTop: 6,
    minHeight: 20,
    justifyContent: 'center',
  },
  deleteText: {
    color: '#ef4444',
    fontSize: 12,
    fontWeight: '700',
  },
  
  emptyCard: {
    alignItems: 'center',
    padding: 24,
    marginVertical: 12,
  },
  emptyEmoji: {
    fontSize: 40,
    marginBottom: 8,
  },
  emptyTitle: {
    fontSize: 15,
    fontWeight: '700',
    marginBottom: 4,
  },
  emptyText: {
    fontSize: 13,
    textAlign: 'center',
    lineHeight: 18,
  },
});
