// Rounded surface with a soft shadow.
//   <Card>…</Card>
//   <Card onPress={open} accessibilityLabel="Open Bella">…</Card>   (subtle press dip)
//   <Card tint="peach">…</Card>                                      (pastel fill)
//   <Card index={i}>…</Card>                                         (staggered entrance, once per screen)
//   <Card elevated={false} padding={12}>…</Card>
import React from 'react';
import { StyleSheet, View } from 'react-native';
import Animated from 'react-native-reanimated';
import { useTheme } from '../context/ThemeContext';
import { AnimatedPressable, enteringFor, useEntranceAllowed, usePressScale } from './motion';

// Cards with index < WRAP_LIMIT keep the entering wrapper structure they always
// had (even when the entrance itself is skipped), so the layout never changes
// between a first visit and a re-mount.
const WRAP_LIMIT = 8;

export const Card = ({
  children,
  style,
  elevated = true,
  onPress,
  onLongPress,
  disabled = false,
  tint,
  outlined = false,
  padding,
  index,
  animated = index != null,
  accessibilityLabel,
  accessibilityHint,
  testID,
}) => {
  const { theme, radius, shadow, isDark } = useTheme();
  const { animatedStyle, handlers } = usePressScale(0.985, disabled);
  const p = tint && theme.pastel[tint];

  const base = [
    styles.card,
    {
      backgroundColor: p ? p.bg : theme.card,
      borderColor: p ? p.border : outlined ? theme.borderStrong : theme.border,
      borderRadius: radius.lg,
      // Light mode: shadow does the work, so the border is almost invisible.
      borderWidth: p || outlined || isDark || !elevated ? 1 : StyleSheet.hairlineWidth,
    },
    padding != null && { padding },
    elevated && !p ? shadow.md : null,
  ];
  const wrap = !!animated && (Number(index) || 0) < WRAP_LIMIT;
  // Entrance only during the screen's first moments (no replay on tab
  // switches, filters or refreshes); see useEntranceAllowed.
  const preset = wrap ? enteringFor(index || 0) : undefined;
  const allowed = useEntranceAllowed(!!preset);
  const entering = allowed ? preset : undefined;

  if (onPress || onLongPress) {
    const pressable = (inner) => (
      <AnimatedPressable
        onPress={onPress}
        onLongPress={onLongPress}
        disabled={disabled}
        {...handlers}
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel}
        accessibilityHint={accessibilityHint}
        accessibilityState={{ disabled }}
        testID={testID}
        style={inner}
      >
        {children}
      </AnimatedPressable>
    );
    if (!wrap) return pressable([...base, animatedStyle, style]);
    // The entering animation and the press-scale both drive `transform`, so
    // the entrance runs on a wrapper that takes the outer layout styles.
    const { outer, inner } = splitLayoutStyle(style);
    return (
      <Animated.View entering={entering} style={outer}>
        {pressable([...base, animatedStyle, inner, outer.flex != null || outer.height != null ? styles.fill : null])}
      </Animated.View>
    );
  }

  if (wrap) {
    return (
      <Animated.View entering={entering} style={[...base, style]} testID={testID}>
        {children}
      </Animated.View>
    );
  }

  return (
    <View style={[...base, style]} testID={testID} accessibilityLabel={accessibilityLabel}>
      {children}
    </View>
  );
};

// Layout keys that belong on the outer (entering) wrapper.
const OUTER_KEYS = [
  'flex', 'flexGrow', 'flexShrink', 'flexBasis', 'alignSelf', 'width', 'minWidth', 'maxWidth', 'height',
  'minHeight', 'maxHeight', 'margin', 'marginTop', 'marginBottom', 'marginLeft', 'marginRight',
  'marginHorizontal', 'marginVertical', 'marginStart', 'marginEnd', 'position', 'top', 'bottom', 'left',
  'right', 'zIndex',
];

function splitLayoutStyle(style) {
  const flat = StyleSheet.flatten(style) || {};
  const outer = {};
  const inner = { marginVertical: 0 }; // cancels the base card margin
  Object.keys(flat).forEach((k) => {
    if (OUTER_KEYS.includes(k)) outer[k] = flat[k];
    else inner[k] = flat[k];
  });
  if (!Object.keys(outer).some((k) => k.startsWith('margin'))) outer.marginVertical = 6;
  if (outer.width != null) inner.width = '100%';
  return { outer, inner };
}

const styles = StyleSheet.create({
  card: { padding: 16, marginVertical: 6 },
  fill: { flexGrow: 1 },
});

export default Card;
