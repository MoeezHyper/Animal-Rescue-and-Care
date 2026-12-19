// Admin picker that hands a street report to one NGO rescuer.
//   <AssignRescuerSheet visible={!!assignFor} report={assignFor}
//     onClose={() => setAssignFor(null)} onAssigned={(updated) => ...} />
// onAssigned(updatedReport | null) runs after a successful assign (null when
// the server did not send the report back, or when someone else changed the
// case first; the caller reloads it then). The sheet shows the toast itself.
import React, { useEffect, useRef, useState } from 'react';
import { View, Text, StyleSheet, ScrollView, Pressable, Modal, Alert } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import Animated from 'react-native-reanimated';
import { useTheme } from '../context/ThemeContext';
import { reportApi } from '../api/index';
import { getErrorMessage } from '../api/axiosClient';
import { Avatar, IconButton, PawLoader, PawSpinner, useToast, fadeIn } from '../ui';
import { invalidateReportQueries } from '../utils/queryKeys';

export default function AssignRescuerSheet({ visible, report, onClose, onAssigned }) {
  const { theme, type, radius, shadow } = useTheme();
  const toast = useToast();
  const [rescuers, setRescuers] = useState(null);
  const [savingId, setSavingId] = useState(null);
  const busyRef = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  const closeRef = useRef(onClose);
  useEffect(() => { closeRef.current = onClose; }, [onClose]);

  // Load the rescuer list the first time the sheet opens; keep it for later opens.
  const open = !!visible && !!report;
  useEffect(() => {
    if (!open || rescuers) return undefined;
    let alive = true;
    reportApi.getRescuers()
      .then((res) => { if (alive && mountedRef.current) setRescuers(res?.data?.rescuers || []); })
      .catch((err) => {
        if (!alive || !mountedRef.current) return;
        closeRef.current?.();
        Alert.alert('Could not load rescuers', getErrorMessage(err));
      });
    return () => { alive = false; };
  }, [open, rescuers]);

  const close = () => { if (!busyRef.current) onClose?.(); };

  const assignTo = async (rescuer) => {
    if (!report || busyRef.current) return;
    busyRef.current = true;
    setSavingId(rescuer.id);
    try {
      const res = await reportApi.assign(report.id, { user_id: rescuer.id });
      invalidateReportQueries();
      busyRef.current = false;
      onAssigned?.(res?.data?.report || null);
      onClose?.();
      toast.success(`Assigned to ${rescuer.name}`);
    } catch (err) {
      busyRef.current = false;
      if (err?.status === 409) {
        invalidateReportQueries();
        onAssigned?.(null);
        onClose?.();
        Alert.alert('Someone just updated this case', 'We loaded the latest version. Check it and try again.');
      } else {
        Alert.alert('Could not assign', getErrorMessage(err));
      }
    } finally {
      busyRef.current = false;
      if (mountedRef.current) setSavingId(null);
    }
  };

  return (
    <Modal visible={open} transparent animationType="fade" onRequestClose={close}>
      <Pressable
        style={[styles.backdrop, { backgroundColor: theme.overlay }]}
        onPress={close}
        accessible={false}
      >
        <Animated.View
          entering={fadeIn(0, 160)}
          style={[styles.sheet, { backgroundColor: theme.card, borderRadius: radius.xl }, shadow.lg]}
          onStartShouldSetResponder={() => true}
        >
          <View style={styles.header}>
            <Text style={[type.h3, styles.flex, { color: theme.text }]} numberOfLines={1} accessibilityRole="header">
              Assign {report?.report_number}
            </Text>
            <IconButton name="close" size="sm" variant="surface" accessibilityLabel="Close" onPress={close} />
          </View>
          {!rescuers ? <PawLoader size="sm" label="Finding rescuers…" /> : rescuers.length === 0 ? (
            <Text style={[type.small, styles.empty, { color: theme.textSecondary }]}>
              No NGO workers have signed up yet. Once one creates an account, you can assign cases here.
            </Text>
          ) : (
            <ScrollView style={styles.list}>
              {rescuers.map((n, i) => {
                const current = report?.assigned_to === n.id;
                const saving = savingId === n.id;
                return (
                  <Animated.View key={n.id} entering={i < 6 ? fadeIn(i * 30) : undefined}>
                    <Pressable
                      onPress={() => assignTo(n)}
                      disabled={!!savingId}
                      accessibilityRole="button"
                      accessibilityLabel={`Assign to ${n.name}${current ? ', current rescuer' : ''}`}
                      accessibilityState={{ busy: saving, disabled: !!savingId }}
                      android_ripple={{ color: theme.primaryLight }}
                      style={({ pressed }) => [
                        styles.row,
                        { borderColor: theme.border, opacity: pressed || (savingId && !saving) ? 0.6 : 1 },
                      ]}
                    >
                      <Avatar name={n.name} size={38} />
                      <View style={styles.flex}>
                        <Text style={[type.bodyStrong, { color: theme.text }]} numberOfLines={1}>
                          {n.name}{current ? '  (current)' : ''}
                        </Text>
                        <Text style={[type.caption, { color: theme.textSecondary }]} numberOfLines={1}>{n.email}</Text>
                      </View>
                      {saving
                        ? <PawSpinner size={16} color={theme.primary} />
                        : <Ionicons name="chevron-forward" size={16} color={theme.textMuted} />}
                    </Pressable>
                  </Animated.View>
                );
              })}
            </ScrollView>
          )}
        </Animated.View>
      </Pressable>
    </Modal>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  backdrop: { flex: 1, justifyContent: 'center', padding: 24 },
  sheet: { padding: 20 },
  header: { flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 12 },
  list: { maxHeight: 360 },
  empty: { textAlign: 'center', paddingVertical: 12 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 12, borderBottomWidth: StyleSheet.hairlineWidth * 2 },
});
