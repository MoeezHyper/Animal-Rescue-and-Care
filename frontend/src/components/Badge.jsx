import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { useTheme } from '../context/ThemeContext';

const STATUS_COLORS = {
  pending: { bg: '#fef3c7', text: '#d97706' },
  in_progress: { bg: '#dbeafe', text: '#2563eb' },
  confirmed: { bg: '#dbeafe', text: '#2563eb' },
  resolved: { bg: '#d1fae5', text: '#065f46' },
  completed: { bg: '#d1fae5', text: '#065f46' },
  available: { bg: '#d1fae5', text: '#065f46' },
  adopted: { bg: '#ede9fe', text: '#7c3aed' },
  cancelled: { bg: '#fee2e2', text: '#dc2626' },
  closed: { bg: '#f1f5f9', text: '#64748b' },
  rejected: { bg: '#fee2e2', text: '#dc2626' },
  failed: { bg: '#fee2e2', text: '#dc2626' },
  approved: { bg: '#d1fae5', text: '#065f46' },
  // Street report urgency levels
  low: { bg: '#f1f5f9', text: '#475569' },
  medium: { bg: '#fef3c7', text: '#b45309' },
  high: { bg: '#ffedd5', text: '#c2410c' },
  critical: { bg: '#fee2e2', text: '#b91c1c' },
};

export const Badge = ({ label, status, style }) => {
  const { theme } = useTheme();
  const colors = STATUS_COLORS[status] || { bg: theme.primaryLight, text: theme.primary };

  return (
    <View style={[styles.badge, { backgroundColor: colors.bg }, style]}>
      <Text style={[styles.text, { color: colors.text }]}>
        {label || status?.replace(/_/g, ' ').toUpperCase()}
      </Text>
    </View>
  );
};

const styles = StyleSheet.create({
  badge: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 20,
    alignSelf: 'flex-start',
  },
  text: { fontSize: 11, fontWeight: '700', letterSpacing: 0.5 },
});
