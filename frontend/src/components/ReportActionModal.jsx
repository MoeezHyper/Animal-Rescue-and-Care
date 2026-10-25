import React, { useEffect, useState } from 'react';
import { Modal, View, Text, StyleSheet, TouchableOpacity, TextInput, Alert, KeyboardAvoidingView, Platform, ScrollView } from 'react-native';
import { useTheme } from '../context/ThemeContext';
import { reportApi } from '../api/index';
import { Button } from './Button';
import { Badge } from './Badge';
import { TRANSITIONS, noteRequired, transitionLabel } from '../utils/streetReports';

/**
 * Bottom-sheet for rescue coordination on one street report.
 * mode: 'status' (staff: change status + optional note) or 'note' (just add a note).
 * onDone(updatedReport | null) is called after a successful write.
 */
export default function ReportActionModal({ visible, report, mode = 'status', onClose, onDone }) {
  const { theme } = useTheme();
  const [target, setTarget] = useState(null);
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (visible) { setTarget(null); setNote(''); }
  }, [visible, report?.id, mode]);

  if (!report) return null;
  const options = mode === 'status' ? TRANSITIONS[report.status] || [] : [];
  const needsNote = target && noteRequired(report.status, target);

  const submit = async () => {
    const text = note.trim();
    if (mode === 'status') {
      if (!target) return Alert.alert('Choose a status', 'Select what happened with this case.');
      if (needsNote && !text) return Alert.alert('Note required', 'Please explain the reason in the note.');
    } else if (!text) {
      return Alert.alert('Empty note', 'Write a short update first.');
    }
    setSaving(true);
    try {
      if (mode === 'status') {
        const res = await reportApi.updateStatus(report.id, { status: target, note: text || undefined });
        onDone?.(res.data.report);
      } else {
        await reportApi.addNote(report.id, text);
        onDone?.(null);
      }
      onClose?.();
    } catch (err) {
      Alert.alert('Could not save', err.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={styles.backdrop}>
        <TouchableOpacity style={{ flex: 1 }} activeOpacity={1} onPress={onClose} />
        <View style={[styles.sheet, { backgroundColor: theme.card, borderColor: theme.border }]}>
          <ScrollView keyboardShouldPersistTaps="handled">
            <View style={styles.headerRow}>
              <Text style={[styles.title, { color: theme.text }]}>
                {mode === 'status' ? '🔄 Update Case' : '📝 Add Note'}
              </Text>
              <Badge status={report.status} />
            </View>
            <Text style={[styles.sub, { color: theme.textSecondary }]}>{report.report_number}</Text>

            {mode === 'status' && (
              options.length ? (
                <View style={styles.options}>
                  {options.map((s) => {
                    const active = target === s;
                    return (
                      <TouchableOpacity
                        key={s}
                        onPress={() => setTarget(s)}
                        style={[styles.option, {
                          borderColor: active ? theme.primary : theme.border,
                          backgroundColor: active ? theme.primaryLight : theme.surface,
                        }]}
                      >
                        <Text style={[styles.optionText, { color: active ? theme.primary : theme.text }]}>
                          {transitionLabel(report.status, s)}
                        </Text>
                      </TouchableOpacity>
                    );
                  })}
                </View>
              ) : (
                <Text style={[styles.sub, { color: theme.textSecondary, marginVertical: 12 }]}>
                  This case is closed — no further status changes.
                </Text>
              )
            )}

            <Text style={[styles.label, { color: theme.textSecondary }]}>
              {mode === 'note' ? 'Coordination note' : needsNote ? 'Reason (required)' : 'Note (optional)'}
            </Text>
            <TextInput
              value={note}
              onChangeText={setNote}
              placeholder={mode === 'note' ? 'e.g. Team dispatched, ETA 15 min' : 'What happened? e.g. Animal taken to shelter'}
              placeholderTextColor={theme.textSecondary}
              multiline
              maxLength={1000}
              style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.surface }]}
            />

            <View style={styles.actions}>
              <Button title="Cancel" variant="secondary" onPress={onClose} style={{ flex: 1 }} />
              <Button
                title={mode === 'status' ? 'Update' : 'Add Note'}
                onPress={submit}
                loading={saving}
                disabled={mode === 'status' && !options.length}
                style={{ flex: 1 }}
              />
            </View>
          </ScrollView>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.45)' },
  sheet: { borderTopLeftRadius: 24, borderTopRightRadius: 24, padding: 20, paddingBottom: 32, borderWidth: 1, maxHeight: '85%' },
  headerRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  title: { fontSize: 18, fontWeight: '800' },
  sub: { fontSize: 12, marginTop: 4 },
  options: { gap: 8, marginTop: 16, marginBottom: 8 },
  option: { borderWidth: 1.5, borderRadius: 12, paddingVertical: 12, paddingHorizontal: 14 },
  optionText: { fontSize: 14, fontWeight: '600' },
  label: { fontSize: 13, fontWeight: '600', marginTop: 12, marginBottom: 6 },
  input: { borderWidth: 1.5, borderRadius: 12, padding: 12, minHeight: 90, textAlignVertical: 'top', fontSize: 14 },
  actions: { flexDirection: 'row', gap: 10, marginTop: 16 },
});
