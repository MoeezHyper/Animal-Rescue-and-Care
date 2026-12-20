// Selectable chip / filter pill with an animated fill.
//   <Chip label="Dogs" selected={f === 'dog'} onPress={() => setF('dog')} />
//   <Chip label="🐱 Cats" />                    (emoji inside label is fine)
//   <Chip label="Urgent" icon="flash" tone="rose" selected />
//   <Chip label="Critical" dot="#EF4444" tone="rose" />   (coloured dot instead of the checkmark)
// tone: pastel name used for the selected state (default brand green).
import React, { useEffect } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import Animated, { interpolateColor, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { useTheme } from '../context/ThemeContext';
import { AnimatedPressable, fadeIn, timing, usePressScale } from './motion';

export const Chip = ({
  label,
  selected = false,
  onPress,
  icon,
  // Any small element drawn before the label, e.g. a <PetFace />.
  leading,
  dot,
  tone,
  size = 'md',
  disabled = false,
  style,
  accessibilityLabel,
}) => {
  const { theme, font, motion } = useTheme();
  const { animatedStyle, handlers } = usePressScale(0.96, disabled);
  const on = useSharedValue(selected ? 1 : 0);

  useEffect(() => {
    on.value = withTiming(selected ? 1 : 0, timing(motion.duration.fast));
  }, [selected, on, motion.duration.fast]);

  const p = tone && theme.pastel[tone];
  const selBg = p ? p.bg : theme.primaryLight;
  const selBorder = p ? p.fg : theme.primary;
  const selFg = p ? p.fg : theme.primary;
  const offBg = theme.surface;
  const offBorder = theme.border;

  const fillStyle = useAnimatedStyle(() => ({
    backgroundColor: interpolateColor(on.value, [0, 1], [offBg, selBg]),
    borderColor: interpolateColor(on.value, [0, 1], [offBorder, selBorder]),
  }));

  const fg = selected ? selFg : theme.text;
  const small = size === 'sm';
  const content = (
    <View style={styles.row}>
      {dot ? <View style={[small ? styles.dotSm : styles.dot, { backgroundColor: dot }]} /> : null}
      {leading || null}
      {selected && !icon && !dot && !leading ? (
        <Animated.View entering={fadeIn(0, 120)}>
          <Ionicons name="checkmark" size={small ? 12 : 14} color={fg} />
        </Animated.View>
      ) : null}
      {icon ? <Ionicons name={icon} size={small ? 12 : 15} color={fg} /> : null}
      <Text
        numberOfLines={1}
        style={[
          { fontSize: small ? 12 : 14, lineHeight: small ? 16 : 19, color: fg },
          font.semibold ? { fontFamily: selected ? font.bold : font.semibold } : { fontWeight: selected ? '700' : '600' },
        ]}
      >
        {label}{' '}
      </Text>
    </View>
  );

  if (!onPress) {
    return <Animated.View style={[styles.chip, small && styles.small, fillStyle, style]}>{content}</Animated.View>;
  }

  return (
    <AnimatedPressable
      onPress={onPress}
      disabled={disabled}
      // visual height is 29–40 pt; the slop brings the touch target to ≥ 44 pt
      hitSlop={small ? HIT_SM : HIT_MD}
      {...handlers}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel || (typeof label === 'string' ? label : undefined)}
      accessibilityState={{ selected, disabled }}
      style={[styles.chip, small && styles.small, fillStyle, animatedStyle, disabled && { opacity: 0.5 }, style]}
    >
      {content}
    </AnimatedPressable>
  );
};

const HIT_MD = { top: 4, bottom: 4, left: 4, right: 4 };
const HIT_SM = { top: 8, bottom: 8, left: 4, right: 4 };

const styles = StyleSheet.create({
  chip: { paddingVertical: 9, paddingHorizontal: 14, borderRadius: 999, borderWidth: 1.5, alignSelf: 'flex-start' },
  small: { paddingVertical: 5, paddingHorizontal: 10 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  dot: { width: 9, height: 9, borderRadius: 5 },
  dotSm: { width: 8, height: 8, borderRadius: 4 },
});

export default Chip;
