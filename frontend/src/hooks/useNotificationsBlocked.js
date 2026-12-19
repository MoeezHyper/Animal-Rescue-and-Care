// True when local reminders can't be shown because the user turned
// notifications off (denied the prompt, switched them off in Settings, or
// switched the reminder channel off) - they have to enable them in Settings.
// Re-checked whenever the screen gains focus and whenever the app returns to
// the foreground, so the hint disappears right after the user turns them on.
// Never true while permission is still undetermined.
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useFocusEffect } from '@react-navigation/native';
import { PERMISSION_ASKED_KEY, isNotificationsBlocked } from '../utils/notificationLogic';

let Notifications = null;
try {
  // eslint-disable-next-line global-require
  Notifications = Platform.OS === 'web' ? null : require('expo-notifications');
} catch (e) {
  Notifications = null;
}

/**
 * @param {object} [opts]
 * @param {boolean} [opts.enabled=true]  skip all checks when false (e.g. roles without reminders)
 * @param {string}  [opts.channelId]     Android reminder channel that may be switched off on its own
 */
export function useNotificationsBlocked({ enabled = true, channelId } = {}) {
  const [blocked, setBlocked] = useState(false);
  const seq = useRef(0);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const check = useCallback(async () => {
    if (!enabled || !Notifications) {
      setBlocked(false);
      return;
    }
    const id = ++seq.current;
    let next = false;
    try {
      const perm = await Notifications.getPermissionsAsync();
      let channelImportance = null;
      if (Platform.OS === 'android' && channelId && (perm?.granted || perm?.ios?.status === 3)) {
        const channel = await Notifications.getNotificationChannelAsync(channelId).catch(() => null);
        channelImportance = channel ? channel.importance : null;
      }
      // Android 13+ reports "denied" before the first prompt too: it only
      // counts once the user was asked (or had granted it before).
      let askedBefore = false;
      if (perm?.granted) {
        AsyncStorage.setItem(PERMISSION_ASKED_KEY, '1').catch(() => {});
      } else if (Platform.OS === 'android' && perm?.status === 'denied') {
        askedBefore = (await AsyncStorage.getItem(PERMISSION_ASKED_KEY).catch(() => null)) === '1';
      }
      next = isNotificationsBlocked(perm, { platform: Platform.OS, channelImportance, askedBefore });
    } catch (e) {
      next = false; // unknown → don't nag
    }
    if (mounted.current && id === seq.current) setBlocked(next);
  }, [enabled, channelId]);

  useFocusEffect(
    useCallback(() => {
      check();
    }, [check])
  );

  useEffect(() => {
    if (!enabled) return undefined;
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') check();
    });
    return () => sub.remove();
  }, [enabled, check]);

  return blocked;
}

export default useNotificationsBlocked;
