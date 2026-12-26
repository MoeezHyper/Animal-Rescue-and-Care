// Number + label tile for dashboards.
//   <StatCard value={pets.length} label="My Pets" icon="paw" tone="mint" />
//   <StatCard value={12} label="Pending" emoji="⏳" tone="butter" countUp onPress={…} />
//   <StatCard value={formatRsShort(4500)} label="Raised" icon="cash-outline" tone="peach" />
//   <StatCard wide … />   full-width row: icon left, label above a bigger number
//                         (for a headline figure or long values like amounts)
// The number never wraps or overflows: it shrinks to fit the tile. For money in
// a narrow tile pass formatRsShort(x) (Rs 12.5K, or ≈ £33 in GBP) and the full amount in
// accessibilityLabel.
// Lay out several in a row: wrap them in <View style={{ flexDirection: 'row', gap: 12 }}>.
// `countUp` animates numeric values: from 0 on the screen's first load (not on
// later re-mounts such as tab switches), and from the previous number whenever
// `value` changes (e.g. 0 → 12 once data has loaded). The
// tween runs on the UI thread (Reanimated); the label is re-rendered only when
// the shown number changes, at most ~20 times per tween, inside a tiny child
// component, so the Card itself never re-renders while counting. With the OS
// Reduce Motion setting the final number shows immediately.
import React, { memo, useEffect, useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useAnimatedReaction, useReducedMotion, useSharedValue, withTiming } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { useTheme } from '../context/ThemeContext';
import { Card } from './Card';
import { FitText } from './FitText';
import { EASE, timing, useEntranceAllowed } from './motion';

const MAX_STEPS = 20;
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

const CountUpText = memo(function CountUpText({ value, style, duration }) {
  const reduceMotion = useReducedMotion();
  const animate = !reduceMotion;
  // Count from 0 only on the screen's first load; a re-mount shows the number.
  const fromZero = useEntranceAllowed(animate);
  const [shown, setShown] = useState(fromZero ? 0 : value);
  const from = useRef(fromZero ? 0 : value);
  const progress = useSharedValue(1);
  const range = useSharedValue({ a: from.current, b: value, step: 1 });

  useEffect(() => {
    const a = from.current;
    from.current = value;
    if (!animate || a === value) {
      setShown(value);
      return;
    }
    const decimals = Number.isInteger(value) && Number.isInteger(a) ? 0 : 1;
    // Quantise so long tweens (0 → 4500) cause ≤ MAX_STEPS re-renders.
    const unit = 10 ** -decimals;
    const step = Math.max(unit, Math.ceil(Math.abs(value - a) / MAX_STEPS / unit) * unit);
    range.value = { a, b: value, step };
    progress.value = 0;
    progress.value = withTiming(1, timing(duration, EASE.out));
  }, [value, animate, duration, progress, range]);

  useAnimatedReaction(
    () => {
      const { a, b, step } = range.value;
      const t = progress.value;
      if (t >= 1) return b;
      const raw = a + (b - a) * t;
      return Math.round(raw / step) * step;
    },
    (next, prev) => {
      if (next !== prev && prev !== null) scheduleOnRN(setShown, next);
    },
  );

  const decimals = Number.isInteger(value) ? 0 : 1;
  const text = isNum(shown) ? (decimals ? shown.toFixed(decimals) : String(Math.round(shown))) : String(shown);
  return (
    <FitText style={style} minScale={0.5} fitTo={decimals ? value.toFixed(decimals) : String(value)}>
      {text}
    </FitText>
  );
});

export const StatCard = ({
  value,
  label,
  icon,
  emoji,
  tone = 'mint',
  countUp = false,
  onPress,
  index,
  style,
  accessibilityLabel,
  wide = false,
}) => {
  const { theme, type, motion } = useTheme();
  const p = theme.pastel[tone] || theme.pastel.mint;

  const number = countUp && isNum(value) ? (
    <CountUpText value={value} duration={motion.duration.countUp} style={[type.number, styles.number, { color: p.fg }]} />
  ) : (
    <FitText style={[type.number, styles.number, { color: p.fg }]} minScale={0.5}>
      {value == null ? '-' : String(value)}
    </FitText>
  );
  const iconNode = emoji ? (
    <Text style={styles.emoji}>{emoji}</Text>
  ) : (
    <Ionicons name={icon || 'paw'} size={wide ? 22 : 18} color={p.fg} />
  );

  return (
    <Card
      onPress={onPress}
      index={index}
      tint={tone}
      elevated={false}
      style={[wide ? styles.wideCard : styles.card, style]}
      accessibilityLabel={accessibilityLabel || `${label}: ${value}`}
    >
      {wide ? (
        <View style={styles.wideRow}>
          <View style={[styles.iconBubbleLg, { backgroundColor: theme.surface }]}>{iconNode}</View>
          <View style={styles.wideTexts}>
            <Text style={[type.smallStrong, { color: theme.textSecondary }]} numberOfLines={1}>
              {label}
            </Text>
            {number}
          </View>
        </View>
      ) : (
        <>
          <View style={[styles.iconBubble, { backgroundColor: theme.surface }]}>{iconNode}</View>
          {number}
          <Text style={[type.caption, { color: theme.textSecondary }]} numberOfLines={2}>
            {label}
          </Text>
        </>
      )}
    </Card>
  );
};

const styles = StyleSheet.create({
  card: { flex: 1, padding: 14, gap: 4, minWidth: 96 },
  wideCard: { paddingVertical: 14, paddingHorizontal: 16 },
  wideRow: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  wideTexts: { flex: 1, gap: 2 },
  iconBubbleLg: { width: 48, height: 48, borderRadius: 24, alignItems: 'center', justifyContent: 'center' },
  iconBubble: { width: 34, height: 34, borderRadius: 17, alignItems: 'center', justifyContent: 'center', marginBottom: 4 },
  emoji: { fontSize: 17 },
  // A touch under type.number (28) so tiles feel lighter; long values still shrink to fit.
  number: { fontSize: 24, lineHeight: 29 },
});

export default StatCard;
