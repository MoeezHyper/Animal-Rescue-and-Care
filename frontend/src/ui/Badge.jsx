// Status pill. API unchanged from the old Badge:
//   <Badge status="pending" />                    -> "PENDING"
//   <Badge label="BOOKABLE" status="available" />
// New (optional):
//   <Badge label="Dog" tone="sky" />              pastel tone instead of a status
//   <Badge status="critical" dot />               leading dot
//   <Badge label="3 due" icon="alarm" size="sm" />
// Known statuses: pending, in_progress, confirmed, resolved, completed,
// available, approved, adopted, cancelled, rejected, failed, closed,
// low, medium, high, critical. Unknown -> brand green.
import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useTheme } from '../context/ThemeContext';

export const Badge = ({ label, status, tone, dot = false, icon, size = 'md', inRow = false, style, textStyle }) => {
  const { theme, font } = useTheme();
  const p = tone && theme.pastel[tone];
  const s = status && theme.status[status];
  const colors = p
    ? { bg: p.bg, fg: p.fg }
    : s || { bg: theme.primaryLight, fg: theme.primary };
  const small = size === 'sm';
  const text = label || (status ? String(status).replace(/_/g, ' ').toUpperCase() : '');

  return (
    <View
      style={[styles.badge, small && styles.small, inRow && styles.inRow, { backgroundColor: colors.bg }, style]}
      accessibilityLabel={text}
    >
      {dot ? <View style={[styles.dot, { backgroundColor: colors.fg }]} /> : null}
      {icon ? <Ionicons name={icon} size={small ? 10 : 12} color={colors.fg} /> : null}
      <Text
        numberOfLines={1}
        style={[
          styles.text,
          small && styles.smallText,
          font.extrabold ? { fontFamily: font.extrabold } : { fontWeight: '800' },
          { color: colors.fg },
          textStyle,
        ]}
      >
        {text}{' '}
      </Text>
    </View>
  );
};

// Alias with a clearer name for new code.
export const StatusPill = Badge;

const styles = StyleSheet.create({
  // In a row next to text or an icon: centred with it, not at the top.
  inRow: { alignSelf: 'center' },
  badge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
    alignSelf: 'flex-start',
  },
  small: { paddingHorizontal: 8, paddingVertical: 2 },
  dot: { width: 6, height: 6, borderRadius: 3 },
  text: { fontSize: 11, lineHeight: 15 },
  smallText: { fontSize: 11, lineHeight: 14 },
});

export default Badge;
