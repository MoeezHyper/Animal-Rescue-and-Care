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

export default function NutritionWeeklyDetailScreen({ navigation, route }) {
  const { theme } = useTheme();
  const {
    fullDateRange = [],
    dailyCalorieTarget = 0,
    total7DayConsumed = 0,
    target7Day = 0,
    progressPercent7Day = 0,
    rawPercent7Day,
    insight7Day = null,
    petName = '',
    daysTracked = 0,
    missedDays = 0,
    weekNumber = 1,
  } = route.params || {};

  // Uncapped % decides the colour (the bar width is capped at 100%)
  const rawPct = Number.isFinite(rawPercent7Day)
    ? rawPercent7Day
    : (target7Day > 0 ? (total7DayConsumed / target7Day) * 100 : 0);
  const elapsedCount = fullDateRange.filter(d => !d.upcoming).length;
  const upcomingCount = fullDateRange.length - elapsedCount;

  const insightColor = insight7Day?.color || theme.primary;
  const insightBg    = insight7Day?.bg    || theme.card;
  const insightBorder= insight7Day?.border|| theme.border;

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: theme.background }}>
      <ScrollView
        contentContainerStyle={styles.container}
        showsVerticalScrollIndicator={false}
      >
        {/* Back */}
        <TouchableOpacity onPress={() => navigation.goBack()}>
          <Text style={[styles.back, { color: theme.primary }]}>← Back</Text>
        </TouchableOpacity>

        {/* Header */}
        <Text style={[styles.title, { color: theme.text }]}>📊 Week {weekNumber} · Calorie Report</Text>
        {petName ? (
          <Text style={[styles.subtitle, { color: theme.textSecondary }]}>
            Week {weekNumber} · <Text style={{ fontWeight: '700', color: theme.text }}>{petName}</Text>
          </Text>
        ) : null}

        {/* ── Weekly Cumulative Section ───────────────────────────────── */}
        <Card style={[styles.cumulativeCard, { borderColor: theme.primary }]}>
          <Text style={[styles.sectionLabel, { color: theme.textSecondary }]}>WEEK {weekNumber} INTAKE</Text>

          <View style={styles.cumulativeRow}>
            <View style={{ flex: 1 }}>
              <Text style={[styles.cumulativeBig, { color: theme.primary }]}>
                {total7DayConsumed.toFixed(0)}{' '}
                <Text style={{ fontSize: 13, color: theme.textSecondary, fontWeight: '500' }}>
                  / {target7Day} kcal
                </Text>
              </Text>
              <Text style={[styles.cumulativeSub, { color: theme.textSecondary }]}>
                {daysTracked} of {elapsedCount} day{elapsedCount === 1 ? '' : 's'} tracked{missedDays > 0 ? ` · ${missedDays} missed` : ''}{upcomingCount > 0 ? ` · ${upcomingCount} upcoming` : ''}
              </Text>
            </View>
            <Text style={[styles.cumulativePct, { color: theme.text }]}>
              {Math.round(rawPct)}%
            </Text>
          </View>

          {/* Progress bar */}
          <View style={[styles.track, { backgroundColor: theme.border }]}>
            <View
              style={[
                styles.fill,
                {
                  width: `${Math.min(progressPercent7Day, 100)}%`,
                  backgroundColor:
                    rawPct > 110
                      ? '#dc2626'
                      : rawPct < 90
                      ? '#d97706'
                      : '#16a34a',
                },
              ]}
            />
          </View>

          {/* 7-Day Insight Banner */}
          {insight7Day && (
            <View style={[styles.insightBanner, { backgroundColor: insightBg, borderColor: insightBorder }]}>
              <View style={[styles.insightIconBox, { backgroundColor: insightColor }]}>
                <Text style={styles.insightEmoji}>{insight7Day.emoji}</Text>
              </View>
              <View style={{ flex: 1 }}>
                <Text style={[styles.insightHeading, { color: insightColor }]}>
                  {insight7Day.heading}
                </Text>
                <Text style={[styles.insightText, { color: insightColor }]}>
                  {insight7Day.text}
                </Text>
              </View>
            </View>
          )}
        </Card>

        {/* ── Per-Day Breakdown ────────────────────────────────────── */}
        <Text style={[styles.sectionTitle, { color: theme.text }]}>Daily Breakdown</Text>

        {fullDateRange.length === 0 && (
          <Card style={styles.dayCard}>
            <Text style={{ color: theme.textSecondary }}>No meals logged yet for this pet.</Text>
          </Card>
        )}

        {fullDateRange.map((entry) => {
          // Today with nothing logged yet is "pending", not "low"
          const pending = entry.isToday && entry.cal == null;
          const dayPct =
            !entry.missed && !entry.upcoming && !pending && dailyCalorieTarget > 0
              ? ((entry.cal || 0) / dailyCalorieTarget) * 100
              : null;
          const isOver  = dayPct !== null && dayPct > 110;
          const isUnder = dayPct !== null && dayPct < 90;
          const isGood  = dayPct !== null && !isOver && !isUnder;

          const tagColor = entry.upcoming || pending
            ? '#2563eb'
            : entry.missed
            ? theme.textSecondary
            : isOver
            ? '#b91c1c'
            : isUnder
            ? '#b45309'
            : '#15803d';
          const tagBg = entry.upcoming || pending
            ? '#dbeafe'
            : entry.missed
            ? theme.border
            : isOver
            ? '#fee2e2'
            : isUnder
            ? '#fef3c7'
            : '#d1fae5';
          const tagLabel = entry.upcoming
            ? '⏳ Upcoming'
            : pending
            ? '⏳ Not logged yet'
            : entry.missed
            ? '— Missed'
            : isOver
            ? '↑ Over'
            : isUnder
            ? '↓ Low'
            : '✓ Good';

          const comment = entry.upcoming
            ? 'This day hasn\'t arrived yet — log meals when the day comes.'
            : pending
            ? 'No meals logged yet today.'
            : entry.missed
            ? 'No meal was logged on this day.'
            : isOver
            ? `${Math.round((entry.cal || 0) - dailyCalorieTarget)} kcal above the ${dailyCalorieTarget} kcal/day limit — consider reducing the portion.`
            : isUnder
            ? `${Math.round(dailyCalorieTarget - (entry.cal || 0))} kcal short of the ${dailyCalorieTarget} kcal/day target — add a small snack or increase portions.`
            : dayPct === null
            ? 'Set a calorie target to compare this day.'
            : `Within the daily target of ${dailyCalorieTarget} kcal — great balance!`;

          return (
            <Card
              key={entry.date}
              style={[
                styles.dayCard,
                { borderLeftColor: tagColor, opacity: entry.upcoming ? 0.55 : entry.missed ? 0.7 : 1 },
              ]}
            >
              {/* Top row: Day label + badge */}
              <View style={styles.dayTopRow}>
                <View>
                  <Text style={[styles.dayLabel, { color: theme.text }]}>
                    Day {entry.dayNum}{entry.isToday ? ' (Today)' : ''}
                  </Text>
                  <Text style={[styles.dayDate, { color: theme.textSecondary }]}>
                    {entry.date}
                  </Text>
                </View>
                <View style={[styles.tagBadge, { backgroundColor: tagBg }]}>
                  <Text style={[styles.tagText, { color: tagColor }]}>{tagLabel}</Text>
                </View>
              </View>

              {/* Progress bar */}
              <View style={[styles.dayTrack, { backgroundColor: theme.border, marginVertical: 10 }]}>
                {(entry.missed || entry.upcoming || dayPct === null) ? (
                  <View style={{ flex: 1, flexDirection: 'row', gap: 2, paddingHorizontal: 2 }}>
                    {[...Array(8)].map((_, i) => (
                      <View
                        key={i}
                        style={{
                          flex: 1,
                          height: '100%',
                          backgroundColor: entry.upcoming || pending ? '#93c5fd' : theme.border,
                          borderRadius: 2,
                          opacity: 0.5,
                        }}
                      />
                    ))}
                  </View>
                ) : (
                  <View
                    style={[
                      styles.dayFill,
                      {
                        width: `${Math.min(dayPct, 100)}%`,
                        backgroundColor: isOver ? '#dc2626' : isUnder ? '#d97706' : '#16a34a',
                      },
                    ]}
                  />
                )}
              </View>

              {/* Calories figure */}
              {dayPct !== null && (
                <Text style={[styles.dayCalText, { color: theme.text }]}>
                  <Text style={{ fontWeight: '800', color: tagColor }}>
                    {(entry.cal || 0).toFixed(0)} kcal
                  </Text>
                  {'  '}
                  <Text style={{ color: theme.textSecondary, fontWeight: '500' }}>
                    / {dailyCalorieTarget} kcal target
                    {'  '}({Math.round(dayPct)}%)
                  </Text>
                </Text>
              )}

              {/* Comment */}
              <View style={[styles.commentBox, { backgroundColor: tagBg, borderColor: tagColor + '30' }]}>
                <Text style={[styles.commentText, { color: tagColor }]}>{comment}</Text>
              </View>
            </Card>
          );
        })}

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

  /* Cumulative card */
  cumulativeCard: { borderWidth: 2, marginBottom: 24 },
  sectionLabel: {
    fontSize: 10,
    fontWeight: '800',
    textTransform: 'uppercase',
    letterSpacing: 0.6,
    marginBottom: 12,
  },
  cumulativeRow: { flexDirection: 'row', alignItems: 'flex-end', marginBottom: 10 },
  cumulativeBig: { fontSize: 22, fontWeight: '900' },
  cumulativeSub: { fontSize: 11, marginTop: 2 },
  cumulativePct: { fontSize: 28, fontWeight: '900' },
  track: { height: 10, borderRadius: 6, overflow: 'hidden', marginBottom: 0 },
  fill: { height: '100%', borderRadius: 6 },

  /* Insight banner inside cumulative card */
  insightBanner: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 12,
    borderWidth: 1,
    borderRadius: 12,
    padding: 12,
    marginTop: 14,
  },
  insightIconBox: {
    width: 30,
    height: 30,
    borderRadius: 15,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  insightEmoji: { fontSize: 14, color: '#fff', fontWeight: '900' },
  insightHeading: { fontSize: 12, fontWeight: '800', marginBottom: 3 },
  insightText: { fontSize: 11, lineHeight: 17, fontWeight: '500' },

  /* Per-day section */
  sectionTitle: { fontSize: 16, fontWeight: '700', marginBottom: 12 },

  dayCard: {
    marginBottom: 12,
    borderLeftWidth: 4,
    paddingLeft: 12,
  },
  dayTopRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
  },
  dayLabel: { fontSize: 15, fontWeight: '800' },
  dayDate: { fontSize: 11, marginTop: 1 },
  tagBadge: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 8,
  },
  tagText: { fontSize: 11, fontWeight: '800' },

  dayTrack: { height: 9, borderRadius: 5, overflow: 'hidden' },
  dayFill: { height: '100%', borderRadius: 5 },

  dayCalText: { fontSize: 13, marginBottom: 8 },

  commentBox: {
    borderRadius: 8,
    borderWidth: 1,
    padding: 10,
  },
  commentText: { fontSize: 12, fontWeight: '500', lineHeight: 18 },
});
