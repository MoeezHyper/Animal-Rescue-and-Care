import React from 'react';
import { TouchableOpacity, Text, StyleSheet, ActivityIndicator, View } from 'react-native';
import { useTheme } from '../context/ThemeContext';

export const Button = ({
  title,
  onPress,
  variant = 'primary',
  size = 'md',
  loading = false,
  disabled = false,
  icon,
  style,
}) => {
  const { theme } = useTheme();

  const bgMap = {
    primary: theme.primary,
    secondary: theme.surface,
    danger: theme.error,
    ghost: 'transparent',
    accent: theme.accent,
  };
  const textMap = {
    primary: '#fff',
    secondary: theme.text,
    danger: '#fff',
    ghost: theme.primary,
    accent: '#fff',
  };
  const borderMap = {
    primary: theme.primary,
    secondary: theme.border,
    danger: theme.error,
    ghost: theme.primary,
    accent: theme.accent,
  };
  const sizeMap = {
    sm: { paddingVertical: 8, paddingHorizontal: 14, fontSize: 13 },
    md: { paddingVertical: 12, paddingHorizontal: 20, fontSize: 15 },
    lg: { paddingVertical: 16, paddingHorizontal: 28, fontSize: 17 },
  };

  return (
    <TouchableOpacity
      onPress={onPress}
      disabled={disabled || loading}
      activeOpacity={0.8}
      style={[
        styles.btn,
        {
          backgroundColor: bgMap[variant] || bgMap.primary,
          borderColor: borderMap[variant],
          paddingVertical: sizeMap[size].paddingVertical,
          paddingHorizontal: sizeMap[size].paddingHorizontal,
          opacity: disabled ? 0.5 : 1,
        },
        style,
      ]}
    >
      {loading ? (
        <ActivityIndicator color={textMap[variant]} size="small" />
      ) : (
        <View style={styles.row}>
          {icon && <View style={styles.icon}>{icon}</View>}
          <Text style={[styles.label, { color: textMap[variant], fontSize: sizeMap[size].fontSize }]}>
            {title}
          </Text>
        </View>
      )}
    </TouchableOpacity>
  );
};

const styles = StyleSheet.create({
  btn: {
    borderRadius: 12,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  label: {
    fontWeight: '600',
    letterSpacing: 0.2,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  icon: {
    marginRight: 4,
  },
});
