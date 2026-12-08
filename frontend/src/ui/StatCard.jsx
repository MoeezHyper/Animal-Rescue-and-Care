// Number + label tile for dashboards.
//   <StatCard value={pets.length} label="My Pets" icon="paw" tone="mint" />
//   <StatCard value={12} label="Pending" emoji="⏳" tone="butter" countUp onPress={…} />
//   <StatCard value="PKR 4,500" label="Raised" icon="cash-outline" tone="peach" />
// Lay out several in a row: wrap them in <View style={{ flexDirection: 'row', gap: 12 }}>.
// `countUp` animates numeric values from 0 once on mount (~700 ms).
import React, { useEffect, useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useTheme } from '../context/ThemeContext';
import { Card } from './Card';

function useCountUp(target, enabled) {
  const numeric = typeof target === 'number' && Number.isFinite(target);
  const [shown, setShown] = useState(enabled && numeric ? 0 : target);
  const done = useRef(!enabled || !numeric);

  useEffect(() => {
    if (!numeric) {
      setShown(target);
      return undefined;
    }
    if (done.current) {
      setShown(target);
      return undefined;
    }
    // One-off tween on first mount; later value changes snap.
    let raf;
    const start = Date.now();
    const DURATION = 700;
    const tick = () => {
      const t = Math.min(1, (Date.now() - start) / DURATION);
      const eased = 1 - (1 - t) ** 3;
      setShown(Math.round(target * eased));
      if (t < 1) raf = requestAnimationFrame(tick);
      else done.current = true;
    };
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      done.current = true;
    };
  }, [target, numeric]);

  return shown;
}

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
}) => {
  const { theme, type } = useTheme();
  const p = theme.pastel[tone] || theme.pastel.mint;
  const shown = useCountUp(value, countUp);

  return (
    <Card
      onPress={onPress}
      index={index}
      tint={tone}
      elevated={false}
      style={[styles.card, style]}
      accessibilityLabel={accessibilityLabel || `${label}: ${value}`}
    >
      <View style={[styles.iconBubble, { backgroundColor: theme.surface }]}>
        {emoji ? (
          <Text style={styles.emoji}>{emoji}</Text>
        ) : (
          <Ionicons name={icon || 'paw'} size={18} color={p.fg} />
        )}
      </View>
      <Text style={[type.number, { color: p.fg }]} numberOfLines={1} adjustsFontSizeToFit>
        {shown == null ? '—' : String(shown)}
      </Text>
      <Text style={[type.caption, { color: theme.textSecondary }]} numberOfLines={2}>
        {label}
      </Text>
    </Card>
  );
};

const styles = StyleSheet.create({
  card: { flex: 1, padding: 14, gap: 4, minWidth: 96 },
  iconBubble: { width: 34, height: 34, borderRadius: 17, alignItems: 'center', justifyContent: 'center', marginBottom: 4 },
  emoji: { fontSize: 17 },
});

export default StatCard;
