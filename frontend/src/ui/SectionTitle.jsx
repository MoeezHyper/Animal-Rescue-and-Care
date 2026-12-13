// Heading above a group of cards, with an optional "See all" style action.
//   <SectionTitle title="Your pets" emoji="🐾" />
//   <SectionTitle title="Recent checks" actionLabel="View all" onAction={…} />
//   <SectionTitle title="Upcoming" subtitle="Next 7 days" icon="calendar-outline" />
import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useTheme } from '../context/ThemeContext';

export const SectionTitle = ({ title, subtitle, emoji, icon, actionLabel, onAction, style }) => {
  const { theme, type } = useTheme();
  return (
    <View style={[styles.row, style]}>
      <View style={styles.left}>
        {emoji ? <Text style={styles.emoji}>{emoji}</Text> : null}
        {icon && !emoji ? <Ionicons name={icon} size={18} color={theme.primary} /> : null}
        <View style={{ flexShrink: 1 }}>
          <Text style={[type.h3, { color: theme.text }]} accessibilityRole="header">
            {title}{' '}
          </Text>
          {subtitle ? <Text style={[type.small, { color: theme.textSecondary }]}>{subtitle}{' '}</Text> : null}
        </View>
      </View>
      {actionLabel && onAction ? (
        <Pressable
          onPress={onAction}
          hitSlop={8}
          accessibilityRole="button"
          accessibilityLabel={actionLabel}
          style={({ pressed }) => [styles.action, { backgroundColor: theme.primaryLight, opacity: pressed ? 0.7 : 1 }]}
        >
          <Text style={[type.caption, { color: theme.primary }]}>{actionLabel}{' '}</Text>
          <Ionicons name="chevron-forward" size={13} color={theme.primary} />
        </Pressable>
      ) : null}
    </View>
  );
};

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 20, marginBottom: 10, gap: 12 },
  left: { flexDirection: 'row', alignItems: 'center', gap: 8, flexShrink: 1 },
  emoji: { fontSize: 18 },
  action: { flexDirection: 'row', alignItems: 'center', gap: 2, paddingVertical: 5, paddingHorizontal: 10, borderRadius: 999 },
});

export default SectionTitle;
