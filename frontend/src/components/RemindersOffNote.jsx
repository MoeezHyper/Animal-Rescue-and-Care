// Small inline note shown when local reminders can't be delivered because the
// user turned notifications off (for the app or for this reminder channel).
// Renders nothing otherwise (never before the first permission prompt).
// Fades in / out (static with Reduce Motion).
import React from 'react';
import { Linking, StyleSheet, Text, View } from 'react-native';
import Animated from 'react-native-reanimated';
import { Ionicons } from '@expo/vector-icons';
import { useTheme } from '../context/ThemeContext';
import { Button, Card, fadeIn, exitFade } from '../ui';
import { useNotificationsBlocked } from '../hooks/useNotificationsBlocked';

/**
 * @param {boolean} [enabled=true]  only for users who get reminders
 * @param {string}  [channelId]     Android reminder channel ("appointments" / "vaccinations")
 */
export function RemindersOffNote({ enabled = true, channelId, style }) {
  const { theme, type } = useTheme();
  const blocked = useNotificationsBlocked({ enabled, channelId });
  if (!enabled || !blocked) return null;
  const p = theme.pastel.butter;
  return (
    <Animated.View entering={fadeIn()} exiting={exitFade()} style={style}>
      <Card tint="butter" elevated={false} padding={12} style={styles.card}>
        <View style={styles.row}>
          <Ionicons name="notifications-off-outline" size={18} color={p.fg} />
          <Text style={[type.small, styles.flex, { color: theme.text }]}>
            Reminders are off — turn on notifications in Settings
          </Text>
          <Button
            title="Open Settings"
            icon="settings-outline"
            size="sm"
            variant="secondary"
            onPress={() => Linking.openSettings().catch(() => {})}
            accessibilityLabel="Open Settings to turn on notifications"
          />
        </View>
      </Card>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  card: { marginVertical: 6 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10 },
});

export default RemindersOffNote;
