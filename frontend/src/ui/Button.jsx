// Button with a subtle press dip, icons and a paw-spinner loading state.
//   <Button title="Save" onPress={save} loading={saving} />
//   <Button title="Cancel" variant="secondary" size="sm" onPress={…} />
//   <Button title="Add pet" icon="add-circle" onPress={…} />           (Ionicons name)
//   <Button title="Next" iconRight="arrow-forward" fullWidth />
// variant: primary | secondary | outline | ghost | soft | danger | accent
// size: sm | md | lg
import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useTheme } from '../context/ThemeContext';
import { AnimatedPressable, usePressScale } from './motion';
import { PawSpinner } from './PawLoader';

const SIZES = {
  sm: { py: 8, px: 14, font: 13, line: 18, icon: 15, minH: 36 },
  md: { py: 12, px: 20, font: 15, line: 20, icon: 18, minH: 48 },
  lg: { py: 15, px: 26, font: 17, line: 22, icon: 20, minH: 56 },
};

export const Button = ({
  title,
  onPress,
  onLongPress,
  variant = 'primary',
  size = 'md',
  loading = false,
  disabled = false,
  icon,
  iconRight,
  fullWidth = false,
  style,
  textStyle,
  accessibilityLabel,
  accessibilityHint,
  testID,
}) => {
  const { theme, font, radius, shadow } = useTheme();
  const inactive = disabled || loading;
  const { animatedStyle, handlers } = usePressScale(0.97, inactive);
  const sz = SIZES[size] || SIZES.md;

  const V = {
    primary: { bg: theme.primary, fg: theme.onPrimary, border: theme.primary, lift: shadow.glow(theme.primary) },
    accent: { bg: theme.accent, fg: theme.onAccent, border: theme.accent, lift: shadow.glow(theme.accent) },
    danger: { bg: theme.error, fg: theme.onError, border: theme.error, lift: shadow.glow(theme.error) },
    secondary: { bg: theme.surface, fg: theme.text, border: theme.border, lift: shadow.sm },
    outline: { bg: 'transparent', fg: theme.primary, border: theme.primary, lift: null },
    // ghost keeps a soft outline so it still reads as a button (screens rely on it).
    ghost: { bg: 'transparent', fg: theme.primary, border: theme.primarySoft, lift: null },
    soft: { bg: theme.primaryLight, fg: theme.primary, border: theme.primaryLight, lift: null },
  };
  const v = V[variant] || V.primary;

  const renderIcon = (ic) => {
    if (!ic) return null;
    if (typeof ic === 'string') return <Ionicons name={ic} size={sz.icon} color={v.fg} />;
    return ic;
  };

  return (
    <AnimatedPressable
      onPress={onPress}
      onLongPress={onLongPress}
      disabled={inactive}
      // size "sm" is 36 pt tall; the slop keeps the touch target ≥ 44 pt
      hitSlop={size === 'sm' ? SM_SLOP : undefined}
      {...handlers}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel || title}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ disabled: inactive, busy: loading }}
      testID={testID}
      style={[
        styles.btn,
        {
          backgroundColor: v.bg,
          borderColor: v.border,
          borderRadius: radius.md,
          paddingVertical: sz.py,
          paddingHorizontal: sz.px,
          minHeight: sz.minH,
          opacity: disabled ? 0.5 : 1,
        },
        !disabled && v.lift,
        fullWidth && styles.full,
        animatedStyle,
        style,
      ]}
    >
      <View style={styles.row}>
        {loading ? <PawSpinner size={sz.icon} color={v.fg} /> : renderIcon(icon)}
        {title != null && title !== '' ? (
          <Text
            numberOfLines={2}
            style={[
              styles.label,
              { color: v.fg, fontSize: sz.font, lineHeight: sz.line },
              font.bold ? { fontFamily: font.bold } : { fontWeight: '700' },
              loading && { opacity: 0.85 },
              textStyle,
            ]}
          >
            {title}{' '}
          </Text>
        ) : null}
        {!loading && renderIcon(iconRight)}
      </View>
    </AnimatedPressable>
  );
};

const SM_SLOP = { top: 4, bottom: 4 };

const styles = StyleSheet.create({
  btn: { borderWidth: 1.5, alignItems: 'center', justifyContent: 'center' },
  full: { alignSelf: 'stretch' },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8 },
  // no letterSpacing: Android clips the last glyph of short labels with it
  label: { textAlign: 'center', flexShrink: 1 },
});

export default Button;
