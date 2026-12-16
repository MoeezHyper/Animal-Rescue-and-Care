// Profile → Server address: point the app at another backend at runtime
// (e.g. the laptop's LAN IP) without a new build. "Test & save" only saves an
// address whose /health answers like our backend; "Use default" goes back to
// the build's EXPO_PUBLIC_API_URL. Rendered as the last child of ProfileScreen's
// root view (SheetOverlay: an in-screen overlay, not an RN Modal, so typing in
// a dev build never triggers the dev-menu shortcuts).
import React, { useContext, useEffect, useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { BottomTabBarHeightContext } from '@react-navigation/bottom-tabs';
import { useTheme } from '../context/ThemeContext';
import { Button, IconButton, Input, useToast } from '../ui';
import { SheetOverlay } from './ReportActionModal';
import {
  DEFAULT_API_URL,
  getApiBaseUrl,
  getServerAddressOverride,
  resetServerAddress,
  setServerAddress,
} from '../services/serverAddress';

export default function ServerAddressSheet({ visible, onClose }) {
  const { theme, type, radius, space } = useTheme();
  const insets = useSafeAreaInsets();
  // Inside a tab navigator the tab bar already covers the bottom inset.
  const tabBarHeight = useContext(BottomTabBarHeightContext);
  const toast = useToast();
  const [text, setText] = useState('');
  const [error, setError] = useState(null);
  const [canForce, setCanForce] = useState(false);
  const [busy, setBusy] = useState(false);
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);

  useEffect(() => {
    if (!visible) return;
    setText(getApiBaseUrl());
    setError(null);
    setCanForce(false);
  }, [visible]);

  const isOverride = Boolean(getServerAddressOverride());
  const p = theme.pastel.sky;

  const save = async (check) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await setServerAddress(text, { check });
      if (!alive.current) return;
      if (res.ok) {
        toast.success(res.url === DEFAULT_API_URL ? 'Using the default server address' : 'Server address saved');
        onClose?.();
      } else {
        setError(res.message);
        // The address is well-formed but didn't answer: allow saving it anyway.
        setCanForce(['unreachable', 'timeout', 'http', 'notOurServer'].includes(res.reason));
      }
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  const useDefault = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await resetServerAddress();
      if (!alive.current) return;
      toast.info('Using the default server address');
      onClose?.();
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  const close = () => {
    if (!busy) onClose?.();
  };

  return (
    <SheetOverlay visible={visible} onRequestClose={close}>
      <View
        style={[
          styles.sheet,
          {
            backgroundColor: theme.card,
            borderColor: theme.border,
            borderTopLeftRadius: radius.xl,
            borderTopRightRadius: radius.xl,
            paddingBottom: space.xl + (tabBarHeight === undefined ? insets.bottom : 0),
          },
        ]}
      >
        <View style={[styles.handle, { backgroundColor: theme.borderStrong }]} />
        <View style={styles.headerRow}>
          <View style={[styles.bubble, { backgroundColor: p.bg }]}>
            <Ionicons name="server-outline" size={20} color={p.fg} />
          </View>
          <View style={styles.flex}>
            <Text style={[type.h3, { color: theme.text }]} accessibilityRole="header">Server address</Text>
            <Text style={[type.small, { color: theme.textSecondary }]}>Where the app finds its backend</Text>
          </View>
          <IconButton name="close" variant="surface" size="sm" onPress={close} disabled={busy} accessibilityLabel="Close" />
        </View>

        <Input
          label="Address"
          placeholder="e.g. 192.168.1.5:5000"
          value={text}
          onChangeText={(v) => {
            setText(v);
            setError(null);
            setCanForce(false);
          }}
          leftIcon="link-outline"
          keyboardType="url"
          autoCapitalize="none"
          autoCorrect={false}
          returnKeyType="done"
          onSubmitEditing={() => save(true)}
          editable={!busy}
          error={error}
          hint="The computer running the backend, as your phone sees it. http:// and /api are added if missing."
          style={styles.input}
          accessibilityLabel="Server address"
        />

        <Text style={[type.caption, { color: theme.textMuted }]} numberOfLines={2}>
          Default: {DEFAULT_API_URL}{isOverride ? '' : ' (in use)'}
        </Text>

        <View style={styles.buttons}>
          <Button
            title="Test & save"
            icon="checkmark-circle-outline"
            loading={busy}
            onPress={() => save(true)}
            fullWidth
            accessibilityLabel="Test the server address and save it"
          />
          {canForce ? (
            <Button
              title="Save anyway"
              variant="secondary"
              disabled={busy}
              onPress={() => save(false)}
              fullWidth
              accessibilityLabel="Save the server address without testing it"
            />
          ) : null}
          {isOverride ? (
            <Button
              title="Use default"
              icon="refresh"
              variant="ghost"
              disabled={busy}
              onPress={useDefault}
              fullWidth
              accessibilityLabel="Go back to the default server address"
            />
          ) : null}
        </View>
      </View>
    </SheetOverlay>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  sheet: { paddingHorizontal: 20, paddingTop: 10, borderWidth: 1, borderBottomWidth: 0, flexShrink: 1 },
  handle: { width: 40, height: 5, borderRadius: 3, alignSelf: 'center', marginBottom: 14 },
  headerRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  bubble: { width: 44, height: 44, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
  input: { marginTop: 16, marginBottom: 6 },
  buttons: { gap: 10, marginTop: 16 },
});
