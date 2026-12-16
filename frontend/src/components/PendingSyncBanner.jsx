// Small, unobtrusive "N scans waiting to sync · Retry now" card for scans that
// were analysed on the phone and are still being saved in the background
// (services/scanSync). Renders nothing when the queue is empty.
import React from 'react';
import { Alert, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useTheme } from '../context/ThemeContext';
import { Button, Card, PawSpinner } from '../ui';
import { scanSync, usePendingScans } from '../services/scanSync';

export function PendingSyncBanner({ style, index }) {
  const { theme, type } = useTheme();
  const pending = usePendingScans();
  if (!pending.length) return null;
  const saving = pending.some((e) => e.status === 'saving');
  const failed = pending.filter((e) => e.status === 'failed').length;
  const p = theme.pastel.butter;
  const n = pending.length;
  const title = `${n} scan${n === 1 ? '' : 's'} waiting to sync`;
  const subtitle = saving
    ? 'Saving to your history now…'
    : failed
      ? `${failed} couldn't be saved yet. Retry now, or discard ${failed === 1 ? 'it' : 'them'}.`
      : "They'll be saved automatically when you're back online.";
  // Scans that gave up (status 'failed') can't be opened anywhere else once
  // their scan screen is closed, so they can be discarded from here.
  const discardFailed = () => {
    Alert.alert(
      `Discard ${failed} unsaved scan${failed === 1 ? '' : 's'}?`,
      "They couldn't be saved to your history and will be removed from this device.",
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Discard',
          style: 'destructive',
          onPress: () => scanSync.list().filter((e) => e.status === 'failed').forEach((e) => scanSync.discard(e.id)),
        },
      ],
    );
  };
  return (
    <Card tint="butter" elevated={false} index={index} style={[styles.card, style]}>
      <View style={styles.row}>
        {saving ? <PawSpinner size={18} color={p.fg} /> : <Ionicons name="cloud-upload-outline" size={20} color={p.fg} />}
        <View style={styles.flex}>
          <Text style={[type.smallStrong, { color: p.fg }]}>{title}</Text>
          <Text style={[type.caption, { color: theme.text }]}>{subtitle}</Text>
        </View>
        {!saving && !failed ? (
          <Button
            title="Retry now"
            icon="refresh"
            size="sm"
            variant="secondary"
            onPress={() => scanSync.retryAll()}
            accessibilityLabel={`Retry saving ${title}`}
          />
        ) : null}
      </View>
      {!saving && failed ? (
        <View style={styles.actions}>
          <Button
            title="Retry now"
            icon="refresh"
            size="sm"
            variant="secondary"
            onPress={() => scanSync.retryAll()}
            accessibilityLabel={`Retry saving ${title}`}
          />
          <Button
            title="Discard"
            icon="trash-outline"
            size="sm"
            variant="secondary"
            onPress={discardFailed}
            accessibilityLabel={`Discard ${failed} unsaved scan${failed === 1 ? '' : 's'}`}
          />
        </View>
      ) : null}
    </Card>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  card: { marginVertical: 6 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 10 },
});

export default PendingSyncBanner;
