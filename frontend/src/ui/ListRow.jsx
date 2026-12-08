// Settings/menu style row: icon bubble, title, subtitle, right slot/chevron.
//   <ListRow icon="person-outline" title="Edit profile" onPress={…} />
//   <ListRow emoji="💉" tone="sky" title="Rabies" subtitle="Due 12 Mar" right={<Badge status="pending" />} />
//   <ListRow icon="log-out-outline" title="Sign out" danger onPress={…} />
// Put several inside a <Card padding={4}> and separate with <Divider inset />.
import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useTheme } from '../context/ThemeContext';

export const ListRow = ({
  icon,
  emoji,
  tone = 'mint',
  title,
  subtitle,
  right,
  onPress,
  chevron = !!onPress,
  danger = false,
  disabled = false,
  style,
  accessibilityLabel,
}) => {
  const { theme, type } = useTheme();
  const p = theme.pastel[tone] || theme.pastel.mint;
  const fg = danger ? theme.error : p.fg;
  const bubbleBg = danger ? theme.errorSoft : p.bg;

  const body = (
    <>
      {icon || emoji ? (
        <View style={[styles.bubble, { backgroundColor: bubbleBg }]}>
          {emoji ? <Text style={styles.emoji}>{emoji}</Text> : <Ionicons name={icon} size={19} color={fg} />}
        </View>
      ) : null}
      <View style={styles.texts}>
        <Text style={[type.bodyStrong, { color: danger ? theme.error : theme.text }]} numberOfLines={1}>
          {title}
        </Text>
        {subtitle ? (
          <Text style={[type.small, { color: theme.textSecondary }]} numberOfLines={2}>
            {subtitle}
          </Text>
        ) : null}
      </View>
      {right}
      {chevron ? <Ionicons name="chevron-forward" size={18} color={theme.textMuted} /> : null}
    </>
  );

  if (!onPress) return <View style={[styles.row, style]}>{body}</View>;
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel || title}
      android_ripple={{ color: theme.primaryLight }}
      style={({ pressed }) => [styles.row, { opacity: disabled ? 0.5 : pressed ? 0.7 : 1 }, style]}
    >
      {body}
    </Pressable>
  );
};

export const Divider = ({ inset = false, spacing = 0, style }) => {
  const { theme } = useTheme();
  return (
    <View
      style={[
        { height: StyleSheet.hairlineWidth * 2, backgroundColor: theme.border, marginVertical: spacing },
        inset && { marginLeft: 64 },
        style,
      ]}
    />
  );
};

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 12, paddingHorizontal: 12, minHeight: 56 },
  bubble: { width: 40, height: 40, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
  emoji: { fontSize: 19 },
  texts: { flex: 1, gap: 1 },
});

export default ListRow;
