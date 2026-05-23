import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  TextInput,
  TouchableOpacity,
  ActivityIndicator,
  RefreshControl,
  SafeAreaView
} from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { useTheme } from '../context/ThemeContext';
import { nutritionApi } from '../api/index';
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

  useFocusEffect(
    useCallback(() => {
      if (petId) {
        loadLogs();
      }
    }, [petId])
  );

  const loadLogs = async () => {
    try {
      setLoading(true);
      const res = await nutritionApi.getLogs(petId);
      setLogs(res.data.logs || []);
    } catch (e) {
      console.log('Error loading logs:', e);
    } finally {
      setLoading(false);
    }
  };

  const onRefresh = async () => {
    setRefreshing(true);
    await loadLogs();
    setRefreshing(false);
  };

  const getFilteredAndSortedLogs = useMemo(() => {
    let result = [...logs];

    // 1. Text Search Filter
    if (searchQuery.trim().length > 0) {
      const q = searchQuery.toLowerCase();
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
        const diffDays = Math.floor(diffTime / (1000 * 60 * 60 * 24));

        if (dateFilter === 'today') {
          return diffDays === 0;
        } else if (dateFilter === '7days') {
          return diffDays >= 0 && diffDays <= 7;
        } else if (dateFilter === '30days') {
          return diffDays >= 0 && diffDays <= 30;
        }
        return true;
      });
    }

    // 3. Sorting
    result.sort((a, b) => {
      if (sortBy === 'newest') {
        return new Date(b.log_date) - new Date(a.log_date);
      } else if (sortBy === 'oldest') {
        return new Date(a.log_date) - new Date(b.log_date);
      } else if (sortBy === 'highest_calories') {
        return parseFloat(b.calories || 0) - parseFloat(a.calories || 0);
      } else if (sortBy === 'lowest_calories') {
        return parseFloat(a.calories || 0) - parseFloat(b.calories || 0);
      }
      return 0;
    });

    return result;
  }, [logs, searchQuery, dateFilter, sortBy]);

  const totalCaloriesFiltered = useMemo(() => {
    return getFilteredAndSortedLogs.reduce((sum, item) => sum + parseFloat(item.calories || 0), 0);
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
                <Text style={[styles.summaryLabel, { color: theme.textSecondary }]}>Projected Energy</Text>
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
        ) : getFilteredAndSortedLogs.length === 0 ? (
          <Card style={styles.emptyCard}>
            <Text style={styles.emptyEmoji}>🍽️</Text>
            <Text style={[styles.emptyTitle, { color: theme.text }]}>No matching food logs</Text>
            <Text style={[styles.emptyText, { color: theme.textSecondary }]}>
              No nutrition tracking items were found with your current filters. Try resetting the filters or typing a different search query.
            </Text>
          </Card>
        ) : (
          getFilteredAndSortedLogs.map((log) => (
            <Card key={log.id} style={styles.logCard}>
              <View style={{ flex: 1 }}>
                <Text style={[styles.logDate, { color: theme.textSecondary }]}>{log.log_date}</Text>
                <Text style={[styles.logFood, { color: theme.text }]}>{log.food_item}</Text>
                {log.notes ? (
                  <Text style={[styles.logNotes, { color: theme.textSecondary }]}>{log.notes}</Text>
                ) : null}
              </View>
              <View style={{ alignItems: 'flex-end' }}>
                <Text style={[styles.logCal, { color: theme.primary }]}>{log.calories} kcal</Text>
                <Text style={[styles.logQty, { color: theme.textSecondary }]}>{log.quantity_grams}g</Text>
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
