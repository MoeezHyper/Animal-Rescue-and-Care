// Round icon-only button. accessibilityLabel is REQUIRED (screen readers).
//   <IconButton name="add" accessibilityLabel="Add pet" onPress={…} />
//   <IconButton name="trash-outline" variant="danger" accessibilityLabel="Delete" />
//   <IconButton name="notifications-outline" badge={3} accessibilityLabel="Reminders" />
// variant: soft (default, tinted) | solid | surface | ghost | danger
// size: sm (34) | md (42) | lg (52) or a number. `family="mci"` uses
// MaterialCommunityIcons instead of Ionicons.
import React from 'react';
import { StyleSheet, Text } from 'react-native';
import Animated from 'react-native-reanimated';
import { Ionicons, MaterialCommunityIcons } from '@expo/vector-icons';
import { useTheme } from '../context/ThemeContext';
import { AnimatedPressable, popCute, usePressScale } from './motion';

const SIZES = { sm: 34, md: 42, lg: 52 };

export const IconButton = ({
  name,
  onPress,
  accessibilityLabel,
  variant = 'soft',
  size = 'md',
  color,
  family = 'ion',
  badge,
  disabled = false,
  style,
  hitSlop = 6,
}) => {
  const { theme, shadow, font } = useTheme();
  const { animatedStyle, handlers } = usePressScale(0.94, disabled);
  const px = typeof size === 'number' ? size : SIZES[size] || SIZES.md;

  const V = {
    soft: { bg: theme.primaryLight, fg: theme.primary, border: 'transparent' },
    solid: { bg: theme.primary, fg: theme.onPrimary, border: theme.primary },
    surface: { bg: theme.surface, fg: theme.text, border: theme.border },
    ghost: { bg: 'transparent', fg: theme.text, border: 'transparent' },
    danger: { bg: theme.errorSoft, fg: theme.error, border: 'transparent' },
  };
  const v = V[variant] || V.soft;
  const Icon = family === 'mci' ? MaterialCommunityIcons : Ionicons;

  return (
    <AnimatedPressable
      onPress={onPress}
      disabled={disabled}
      hitSlop={hitSlop}
      {...handlers}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled }}
      style={[
        styles.btn,
        { width: px, height: px, borderRadius: px / 2, backgroundColor: v.bg, borderColor: v.border },
        variant === 'surface' && shadow.sm,
        disabled && { opacity: 0.45 },
        animatedStyle,
        style,
      ]}
    >
      <Icon name={name} size={Math.round(px * 0.48)} color={color || v.fg} />
      {badge ? (
        // keyed by the count so a new number pops in (gently)
        <Animated.View key={String(badge)} entering={popCute()} style={[styles.badge, { backgroundColor: theme.error, borderColor: theme.surface }]}>
          <Text style={[styles.badgeText, font.extrabold ? { fontFamily: font.extrabold } : { fontWeight: '800' }]}>
            {badge > 99 ? '99+' : String(badge)}
          </Text>
        </Animated.View>
      ) : null}
    </AnimatedPressable>
  );
};

const styles = StyleSheet.create({
  btn: { alignItems: 'center', justifyContent: 'center', borderWidth: 1 },
  badge: {
    position: 'absolute',
    top: -3,
    right: -3,
    minWidth: 18,
    height: 18,
    borderRadius: 9,
    paddingHorizontal: 4,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 2,
  },
  badgeText: { color: '#FFFFFF', fontSize: 10, lineHeight: 12 },
});

export default IconButton;
