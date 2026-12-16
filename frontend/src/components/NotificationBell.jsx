// Bell with the unread count, for the dashboard hero banners. Opens the
// in-app Notifications inbox (a Home stack screen, so this is a push).
// Polls the feed every minute while its dashboard is visible.
import React from 'react';
import { useNavigation } from '@react-navigation/native';
import { useTheme } from '../context/ThemeContext';
import { IconButton, hexToRgba } from '../ui';
import { useNotificationInbox } from '../hooks/useNotificationInbox';

export function NotificationBell({ style }) {
  const { theme } = useTheme();
  const navigation = useNavigation();
  const { unreadCount } = useNotificationInbox({ poll: true });
  const label = unreadCount ? `Notifications, ${unreadCount} unread` : 'Notifications';
  return (
    <IconButton
      name="notifications-outline"
      size="sm"
      badge={unreadCount || undefined}
      color={theme.onPrimary}
      accessibilityLabel={label}
      onPress={() => navigation.navigate('Notifications')}
      style={[{ backgroundColor: hexToRgba(theme.onPrimary, 0.18), borderColor: 'transparent' }, style]}
    />
  );
}

export default NotificationBell;
