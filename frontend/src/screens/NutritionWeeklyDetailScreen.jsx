import React, { useEffect } from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import Svg, { Circle } from 'react-native-svg';
import Animated, {
  useAnimatedProps,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withTiming,
} from 'react-native-reanimated';
import { useTheme } from '../context/ThemeContext';
import { Screen, ScreenHeader, SectionTitle, Card, Badge, ProgressBar, EmptyState, FadeInView, fadeIn, timingConfig } from '../ui';
import { possessive } from './ai/checks';

// ── Display helpers ──────────────────────────────────────────────────────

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
/** "12 to 18 Dec", or "29 Nov to 5 Dec" when the week spans two months. */
const weekRangeLabel = (startYmd, endYmd) => {
  const a = parseYmd(startYmd);
  const b = parseYmd(endYmd);
  if (!a || !b) return '';
  const from = a.getMonth() === b.getMonth() ? `${a.getDate()}` : `${a.getDate()} ${MONTH_SHORT[a.getMonth()]}`;
  return `${from} to ${b.getDate()} ${MONTH_SHORT[b.getMonth()]}`;
};
/** "Mon, 3 Dec" (year added when it isn't this year). */
const prettyDate = (ymd) => {
  const d = parseYmd(ymd);
  if (!d) return ymd || '';
  const year = d.getFullYear() !== new Date().getFullYear() ? ` ${d.getFullYear()}` : '';
  return `${DAY_SHORT[d.getDay()]}, ${d.getDate()} ${MONTH_SHORT[d.getMonth()]}${year}`;
};

const TONE_FOR_STATUS = { under: 'butter', over: 'rose', good: 'mint', ok: 'mint' };
const ICON_FOR_STATUS = { under: 'trending-down', over: 'trending-up', good: 'checkmark-circle', ok: 'checkmark-circle' };

const AnimatedCircle = Animated.createAnimatedComponent(Circle);
const clamp01 = (n) => Math.max(0, Math.min(1, Number(n) || 0));

/** Donut ring that sweeps to `value` (0..1) once, then follows changes. */
function ProgressRing({ size = 120, stroke = 12, value = 0, color, trackColor, children }) {
  const r = (size - stroke) / 2;
  const circumference = 2 * Math.PI * r;
  const progress = useSharedValue(0);
  const v = clamp01(value);

  useEffect(() => {
    progress.value = withDelay(80, withTiming(v, timingConfig(500)));
  }, [v, progress]);

  const arcProps = useAnimatedProps(() => ({
    strokeDashoffset: circumference * (1 - progress.value),
    strokeOpacity: progress.value > 0.004 ? 1 : 0,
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

const BAR_CAP = 1.3; // bars top out at 130 % of the daily target

/** One animated bar of the weekly chart. */
function WeekBar({ entry, target, index, height }) {
  const { theme } = useTheme();
  const pending = entry.isToday && entry.cal == null;
  const hasCal = entry.cal != null && target > 0;
  const pct = hasCal ? entry.cal / target : 0;
  const ratio = hasCal ? Math.min(pct, BAR_CAP) / BAR_CAP : 0;
  const color = pct > 1.1 ? theme.error : pct < 0.9 ? theme.warning : theme.primary;
  const h = useSharedValue(0);

  useEffect(() => {
    h.value = withDelay(80 + Math.min(index, 6) * 30, withTiming(ratio, timingConfig(400)));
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
              ? { borderWidth: 1.5, borderColor: pending ? theme.primary : theme.borderStrong, borderStyle: 'dashed', height: 18, borderRadius: 9 }
              : { backgroundColor: theme.border },
          ]}
        />
      )}
    </View>
  );
}

/** Weekly bar chart with a dashed goal line and per-day labels. */
function WeekChart({ days, target, height = 120 }) {
  const { theme, type, font } = useTheme();
  const goalBottom = height / BAR_CAP;
  const strong = font.extrabold ? { fontFamily: font.extrabold } : { fontWeight: '800' };
  return (
    <View
      accessible
      accessibilityLabel={`Daily calories: ${days.map(d => `${weekdayShort(d.date)} ${d.cal != null ? Math.round(d.cal) + ' kcal' : d.upcoming ? 'upcoming' : 'no meals'}`).join(', ')}`}
    >
      <View style={{ height }}>
        <View style={[styles.goalLine, { bottom: goalBottom }]} pointerEvents="none">
          {Array.from({ length: 26 }).map((_, i) => (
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
          <View key={d.date} style={styles.barLabelCol}>
            <Text style={[type.caption, { color: d.isToday ? theme.primary : theme.textSecondary }, d.isToday && strong]}>
              {weekdayShort(d.date)}{' '}
            </Text>
            <Text style={[type.caption, { color: theme.textMuted, fontSize: 11, lineHeight: 14 }]} numberOfLines={1}>
              {d.cal != null ? Math.round(d.cal) : '-'}{' '}
            </Text>
          </View>
        ))}
      </View>
      <View style={styles.legendRow}>
        <View style={styles.legendItem}>
          <View style={[styles.legendDash, { backgroundColor: theme.borderStrong }]} />
          <Text style={[type.caption, { color: theme.textSecondary }]}>Daily goal{' '}</Text>
        </View>
        <View style={styles.legendItem}>
          <View style={[styles.legendDot, { backgroundColor: theme.primary }]} />
          <Text style={[type.caption, { color: theme.textSecondary }]}>Good{' '}</Text>
        </View>
        <View style={styles.legendItem}>
          <View style={[styles.legendDot, { backgroundColor: theme.warning }]} />
          <Text style={[type.caption, { color: theme.textSecondary }]}>Low{' '}</Text>
        </View>
        <View style={styles.legendItem}>
          <View style={[styles.legendDot, { backgroundColor: theme.error }]} />
          <Text style={[type.caption, { color: theme.textSecondary }]}>Over{' '}</Text>
        </View>
      </View>
    </View>
  );
}

/** Small number + label tile. */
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

export default function NutritionWeeklyDetailScreen({ navigation, route }) {
  const { theme, type, space, radius } = useTheme();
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
    weekRange: weekRangeParam,
  } = route.params || {};
  // Older callers only sent weekNumber: work the range out from the days.
  const weekRange = weekRangeParam || (fullDateRange.length > 0
    ? weekRangeLabel(fullDateRange[0].date, fullDateRange[fullDateRange.length - 1].date)
    : '');

  // Uncapped % decides the colour (the bar width is capped at 100%)
  const rawPct = Number.isFinite(rawPercent7Day)
    ? rawPercent7Day
    : (target7Day > 0 ? (total7DayConsumed / target7Day) * 100 : 0);
  const elapsedCount = fullDateRange.filter(d => !d.upcoming).length;
  const upcomingCount = fullDateRange.length - elapsedCount;

  const weekTone = rawPct > 110 ? 'rose' : rawPct < 90 ? 'butter' : 'mint';
  const weekColor = rawPct > 110 ? theme.error : rawPct < 90 ? theme.warning : theme.primary;
  const insightPastel = insight7Day ? theme.pastel[TONE_FOR_STATUS[insight7Day.status] || 'mint'] : null;

  return (
    <Screen>
      <ScreenHeader
        title={`${possessive(petName)} week`}
        subtitle={weekRange ? `This week, ${weekRange}` : 'Calories each day this week'}
      />

      {/* ── Weekly Cumulative Section ───────────────────────────────── */}
      <FadeInView>
        <Card style={{ marginTop: 0 }}>
          <Text style={[type.overline, { color: theme.textSecondary }]}>Eaten this week</Text>

          <View style={[styles.heroRow, { marginTop: space.md }]}>
            <ProgressRing
              value={Math.min(progressPercent7Day, 100) / 100}
              color={weekColor}
              trackColor={theme.surfaceAlt}
            >
              <Text style={[type.h2, { color: theme.text }]}>{Math.round(rawPct)}%{' '}</Text>
              <Text style={[type.caption, { color: theme.textMuted }]}>of goal{' '}</Text>
            </ProgressRing>

            <View style={styles.flex1}>
              <Text style={[type.number, { color: theme.text }]} numberOfLines={1} adjustsFontSizeToFit>
                {Math.round(Number(total7DayConsumed) || 0)}
              </Text>
              <Text style={[type.small, { color: theme.textSecondary }]}>/ {target7Day} kcal</Text>
              <Text style={[type.caption, { color: theme.textSecondary, marginTop: space.sm }]}>
                {daysTracked} of {elapsedCount} day{elapsedCount === 1 ? '' : 's'} tracked{missedDays > 0 ? ` · ${missedDays} missed` : ''}{upcomingCount > 0 ? ` · ${upcomingCount} upcoming` : ''}
              </Text>
            </View>
          </View>

          <ProgressBar
            value={Math.min(progressPercent7Day, 100) / 100}
            tone={weekTone}
            height={10}
            showPaw
            style={{ marginTop: space.lg }}
            accessibilityLabel="This week's calories against the goal"
          />

          <View style={[styles.statRow, { marginTop: space.md }]}>
            <MiniStat value={daysTracked} label="Tracked" tone="mint" />
            <MiniStat value={missedDays} label="Missed" tone={missedDays > 0 ? 'butter' : null} />
            {upcomingCount > 0 && <MiniStat value={upcomingCount} label="Upcoming" tone="sky" />}
          </View>

          {/* 7-Day Insight Banner */}
          {insight7Day && (
            <Animated.View
              entering={fadeIn(120, 220)}
              style={[styles.insightBanner, { backgroundColor: insightPastel.bg, borderColor: insightPastel.border, borderRadius: radius.md }]}
            >
              <View style={[styles.insightIconBox, { backgroundColor: theme.surface }]}>
                <Ionicons name={ICON_FOR_STATUS[insight7Day.status] || 'information-circle'} size={16} color={insightPastel.fg} />
              </View>
              <View style={styles.flex1}>
                <Text style={[type.smallStrong, { color: insightPastel.fg, marginBottom: 2 }]}>
                  {insight7Day.heading}
                </Text>
                <Text style={[type.small, { color: theme.text }]}>
                  {insight7Day.text}
                </Text>
              </View>
            </Animated.View>
          )}
        </Card>
      </FadeInView>

      {/* ── Weekly chart ─────────────────────────────────────────── */}
      {fullDateRange.length > 0 && (
        <>
          <SectionTitle title="Calories each day" subtitle={`Goal: ${dailyCalorieTarget} kcal a day`} />
          <FadeInView index={1}>
            <Card style={{ marginTop: 0 }}>
              <WeekChart days={fullDateRange} target={dailyCalorieTarget} />
            </Card>
          </FadeInView>
        </>
      )}

      {/* ── Per-Day Breakdown ────────────────────────────────────── */}
      <SectionTitle title="Day by day" />

      {fullDateRange.length === 0 && (
        <EmptyState compact mascot="bowl" tone="peach" title="No meals yet" message={`Meals you add for ${petName || 'your pet'} show up here.`} />
      )}

      {fullDateRange.map((entry, i) => {
        // Today with nothing logged yet is "pending", not "low"
        const pending = entry.isToday && entry.cal == null;
        const dayPct =
          !entry.missed && !entry.upcoming && !pending && dailyCalorieTarget > 0
            ? ((entry.cal || 0) / dailyCalorieTarget) * 100
            : null;
        const isOver  = dayPct !== null && dayPct > 110;
        const isUnder = dayPct !== null && dayPct < 90;

        const tone = entry.upcoming || pending
          ? 'sky'
          : entry.missed
          ? null
          : isOver
          ? 'rose'
          : isUnder
          ? 'butter'
          : 'mint';
        const p = tone ? theme.pastel[tone] : null;
        const accent = p ? p.fg : theme.borderStrong;
        const tagIcon = entry.upcoming || pending
          ? 'hourglass-outline'
          : entry.missed
          ? 'remove'
          : isOver
          ? 'arrow-up'
          : isUnder
          ? 'arrow-down'
          : 'checkmark';
        const tagLabel = entry.upcoming
          ? 'Upcoming'
          : pending
          ? 'No meals yet'
          : entry.missed
          ? 'Missed'
          : isOver
          ? 'Over'
          : isUnder
          ? 'Low'
          : 'Good';

        const comment = entry.upcoming
          ? 'This day is still to come.'
          : pending
          ? 'No meals added yet today.'
          : entry.missed
          ? 'No meals were added on this day.'
          : isOver
          ? `${Math.round((entry.cal || 0) - dailyCalorieTarget)} kcal over the ${dailyCalorieTarget} kcal daily goal. A smaller portion next time helps.`
          : isUnder
          ? `${Math.round(dailyCalorieTarget - (entry.cal || 0))} kcal under the ${dailyCalorieTarget} kcal daily goal. A small snack or a bigger portion helps.`
          : dayPct === null
          ? 'Set a daily goal to compare this day.'
          : `Right on the ${dailyCalorieTarget} kcal daily goal.`;

        const date = parseYmd(entry.date);

        return (
          // Dimming lives on a plain wrapper: Card's entering fade animates
          // opacity on its own view and would otherwise override it.
          <View key={entry.date} style={{ opacity: entry.upcoming ? 0.6 : entry.missed ? 0.75 : 1 }}>
          <Card
            index={i}
            style={[styles.dayCard, { borderLeftColor: accent }]}
          >
            {/* Top row: date bubble + day label + badge */}
            <View style={styles.dayTopRow}>
              <View style={[styles.dateBubble, { backgroundColor: p ? p.bg : theme.surfaceAlt, borderRadius: radius.md }]}>
                <Text style={[type.caption, { color: p ? p.fg : theme.textSecondary, fontSize: 11, lineHeight: 13 }]}>
                  {weekdayShort(entry.date)}{' '}
                </Text>
                <Text style={[type.title, { color: p ? p.fg : theme.textSecondary }]}>{date ? date.getDate() : '-'}{' '}</Text>
              </View>
              <View style={styles.flex1}>
                <Text style={[type.title, { color: theme.text }]}>
                  Day {entry.dayNum}{entry.isToday ? ' (Today)' : ''}
                </Text>
                <Text style={[type.caption, { color: theme.textSecondary }]}>
                  {prettyDate(entry.date)}
                </Text>
              </View>
              <Badge label={tagLabel} icon={tagIcon} tone={tone || undefined} status={tone ? undefined : 'closed'} />
            </View>

            {/* Progress bar */}
            {dayPct !== null ? (
              <ProgressBar
                value={Math.min(dayPct, 100) / 100}
                tone={tone}
                height={9}
                style={{ marginTop: space.md }}
                accessibilityLabel={`Day ${entry.dayNum} intake`}
              />
            ) : (
              <View style={[styles.segmentRow, { marginTop: space.md }]}>
                {[...Array(8)].map((_, k) => (
                  <View
                    // eslint-disable-next-line react/no-array-index-key
                    key={k}
                    style={[styles.segment, { backgroundColor: entry.upcoming || pending ? theme.pastel.sky.bg : theme.surfaceAlt }]}
                  />
                ))}
              </View>
            )}

            {/* Calories figure */}
            {dayPct !== null && (
              <Text style={[type.small, { color: theme.textSecondary, marginTop: space.sm }]}>
                <Text style={[type.smallStrong, { color: accent }]}>
                  {Math.round(Number(entry.cal) || 0)} kcal
                </Text>
                {'  '}/ {dailyCalorieTarget} kcal goal{'  '}({Math.round(dayPct)}%)
              </Text>
            )}

            {/* Comment */}
            <View style={[styles.commentBox, { backgroundColor: p ? p.bg : theme.surfaceAlt, borderRadius: radius.sm }]}>
              <Text style={[type.small, { color: theme.text }]}>{comment}</Text>
            </View>
          </Card>
          </View>
        );
      })}
    </Screen>
  );
}

const styles = StyleSheet.create({
  flex1: { flex: 1 },

  /* Hero */
  heroRow: { flexDirection: 'row', alignItems: 'center', gap: 18 },
  statRow: { flexDirection: 'row', gap: 10 },
  miniStat: { flex: 1, borderRadius: 14, paddingVertical: 8, alignItems: 'center' },
  insightBanner: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 10,
    borderWidth: 1,
    padding: 12,
    marginTop: 14,
  },
  insightIconBox: { width: 28, height: 28, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },

  /* Chart */
  barsRow: { flexDirection: 'row', justifyContent: 'space-between', gap: 6 },
  barTrack: { flex: 1, alignItems: 'center', justifyContent: 'flex-end' },
  bar: { width: '60%', maxWidth: 26, borderRadius: 8 },
  barStub: { width: 18, height: 6, borderRadius: 3 },
  barLabelCol: { flex: 1, alignItems: 'center', marginTop: 6 },
  goalLine: { position: 'absolute', left: 0, right: 0, flexDirection: 'row', justifyContent: 'space-between' },
  goalDash: { width: 6, height: 1.5, borderRadius: 1 },
  legendRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 14, marginTop: 14, justifyContent: 'center' },
  legendItem: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  legendDot: { width: 8, height: 8, borderRadius: 4 },
  legendDash: { width: 12, height: 2, borderRadius: 1 },

  /* Per-day cards */
  dayCard: { borderLeftWidth: 4 },
  dayTopRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  dateBubble: { width: 44, height: 46, alignItems: 'center', justifyContent: 'center' },
  segmentRow: { flexDirection: 'row', gap: 3, height: 9 },
  segment: { flex: 1, borderRadius: 3 },
  commentBox: { padding: 10, marginTop: 10 },
});
