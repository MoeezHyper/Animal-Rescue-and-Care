// Selectable chip / filter pill with an animated fill.
//   <Chip label="Dogs" selected={f === 'dog'} onPress={() => setF('dog')} />
//   <Chip label="🐱 Cats" />                    (emoji inside label is fine)
//   <Chip label="Urgent" icon="flash" tone="rose" selected />
// tone: pastel name used for the selected state (default brand green).
import React, { useEffect } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import Animated, { interpolateColor, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { useTheme } from '../context/ThemeContext';
import { AnimatedPressable, usePressScale } from './motion';

export const Chip = ({
  label,
  selected = false,
  onPress,
  icon,
  tone,
  size = 'md',
  disabled = false,
  style,
  accessibilityLabel,
}) => {
  const { theme, font, motion } = useTheme();
  const { animatedStyle, handlers } = usePressScale(0.94, disabled);
  const on = useSharedValue(selected ? 1 : 0);

  useEffect(() => {
    on.value = withTiming(selected ? 1 : 0, { duration: motion.duration.base });
  }, [selected, on, motion.duration.base]);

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
      {selected && !icon ? <Ionicons name="checkmark" size={small ? 12 : 14} color={fg} /> : null}
      {icon ? <Ionicons name={icon} size={small ? 12 : 15} color={fg} /> : null}
      <Text
        numberOfLines={1}
        style={[
          { fontSize: small ? 12 : 14, lineHeight: small ? 16 : 19, color: fg },
          font.semibold ? { fontFamily: selected ? font.bold : font.semibold } : { fontWeight: selected ? '700' : '600' },
        ]}
      >
        {label}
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

const styles = StyleSheet.create({
  chip: { paddingVertical: 9, paddingHorizontal: 14, borderRadius: 999, borderWidth: 1.5, alignSelf: 'flex-start' },
  small: { paddingVertical: 5, paddingHorizontal: 10 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 5 },
});

export default Chip;
