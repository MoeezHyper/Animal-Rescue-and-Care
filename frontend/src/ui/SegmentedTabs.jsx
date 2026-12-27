// In-screen tab switcher with a sliding pill (e.g. Browse / My listings /
// Applications). Keep the existing label text when migrating.
//   <SegmentedTabs
//     options={[{ key: 'browse', label: 'Browse' }, { key: 'mine', label: 'My listings' }]}
//     value={tab}
//     onChange={setTab}
//   />
// options may also be plain strings: ['Upcoming', 'Past'] (key === label).
// An option can carry `icon` (a small element, about 18 pt) shown before its label.
import React, { useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { useTheme } from '../context/ThemeContext';
import { EASE, timing } from './motion';

export function SegmentedTabs({ options = [], value, onChange, style }) {
  const { theme, type, radius, shadow, font } = useTheme();
  const items = options.map((o) => (typeof o === 'string' ? { key: o, label: o } : o));
  const [w, setW] = useState(0);
  const idx = Math.max(0, items.findIndex((o) => o.key === value));
  const x = useSharedValue(0);
  const segW = items.length && w > 8 ? (w - 8) / items.length : 0;

  const placed = useRef(false);
  const lastW = useRef(0);

  useEffect(() => {
    if (segW <= 0) return;
    // First placement (and re-layouts, e.g. rotation) jump; tab changes glide
    // (eased, no overshoot).
    const target = idx * segW;
    if (!placed.current || lastW.current !== segW) {
      placed.current = true;
      x.value = target;
    } else {
      x.value = withTiming(target, timing(220, EASE.out));
    }
    lastW.current = segW;
  }, [idx, segW, x]);

  // transform only (no width/left animation) so it stays on the UI thread
  const pill = useAnimatedStyle(() => ({ transform: [{ translateX: x.value }] }));

  return (
    <View
      onLayout={(e) => setW(e.nativeEvent.layout.width)}
      accessibilityRole="tablist"
      style={[styles.track, { backgroundColor: theme.surfaceAlt, borderRadius: radius.md, borderColor: theme.border }, style]}
    >
      {w > 0 ? (
        <Animated.View
          style={[
            styles.pill,
            { width: segW, borderRadius: radius.md - 4, backgroundColor: theme.surface },
            shadow.sm,
            pill,
          ]}
        />
      ) : null}
      {items.map((o) => {
        const active = o.key === value;
        return (
          <Pressable
            key={o.key}
            onPress={() => onChange && onChange(o.key)}
            accessibilityRole="tab"
            accessibilityState={{ selected: active }}
            accessibilityLabel={typeof o.label === 'string' ? o.label : undefined}
            hitSlop={SEG_SLOP}
            style={({ pressed }) => [styles.seg, pressed && !active && styles.segPressed]}
          >
            {o.icon || null}
            <Text
              numberOfLines={1}
              style={[
                type.smallStrong,
                o.icon ? styles.iconLabel : null,
                { color: active ? theme.primary : theme.textSecondary },
                active && font.bold ? { fontFamily: font.bold } : null,
              ]}
            >
              {o.label}{' '}
            </Text>
            {o.count != null ? (
              <View style={[styles.count, { backgroundColor: active ? theme.primaryLight : theme.border }]}>
                <Text style={[type.caption, { color: active ? theme.primary : theme.textSecondary, fontSize: 11 }]}>{o.count}{' '}</Text>
              </View>
            ) : null}
          </Pressable>
        );
      })}
    </View>
  );
}

// segments are ~36 pt tall; the slop takes the touch target to 44 pt
const SEG_SLOP = { top: 4, bottom: 4 };

const styles = StyleSheet.create({
  track: { flexDirection: 'row', padding: 4, borderWidth: 1, marginVertical: 8 },
  pill: { position: 'absolute', top: 4, bottom: 4, left: 4 },
  seg: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', paddingVertical: 9, gap: 6 },
  segPressed: { opacity: 0.6 },
  iconLabel: { flexShrink: 1 },
  count: { minWidth: 20, paddingHorizontal: 6, borderRadius: 10, alignItems: 'center' },
});

export default SegmentedTabs;
