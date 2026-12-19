// Dropdown field that looks like <Input>: tap it to open a list of choices
// right under the field (inline, so it also works inside sheets and modals).
//   <SelectField label="Breed (optional)" leftIcon="ribbon-outline" value={breed}
//     options={["Bengal", "Persian"]} onChange={setBreed} placeholder="Pick a breed"
//     clearLabel="Not sure" />
// A value that is not in `options` (e.g. typed in an older version) is kept and
// shown as the first choice, so opening the list never loses it.
// `disabled` + `disabledText` show a hint instead of opening (e.g. "Pick cat or dog first").
import React, { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useTheme } from '../context/ThemeContext';

export const SelectField = ({
  label,
  value,
  options = [],
  onChange,
  placeholder = 'Choose',
  leftIcon,
  clearLabel,
  disabled = false,
  disabledText,
  style,
}) => {
  const { theme, type, radius } = useTheme();
  const [open, setOpen] = useState(false);
  const isOpen = open && !disabled;

  const choices = value && !options.includes(value) ? [value, ...options] : options;
  const pick = (next) => {
    setOpen(false);
    if (onChange) onChange(next);
  };

  const shown = disabled && disabledText ? disabledText : value || placeholder;
  const muted = disabled || !value;

  return (
    <View style={[styles.wrapper, style]}>
      {label ? (
        <Text style={[type.smallStrong, styles.label, { color: isOpen ? theme.primary : theme.textSecondary }]}>
          {label}
        </Text>
      ) : null}
      <Pressable
        onPress={() => !disabled && setOpen((o) => !o)}
        accessibilityRole="button"
        accessibilityLabel={`${label || 'Choose'}: ${value || 'none chosen'}`}
        accessibilityState={{ expanded: isOpen, disabled }}
        style={[
          styles.row,
          {
            backgroundColor: disabled ? theme.surfaceAlt || theme.background : theme.surface,
            borderColor: isOpen ? theme.primary : theme.border,
            borderRadius: radius.md,
          },
          isOpen && { borderBottomLeftRadius: 0, borderBottomRightRadius: 0 },
        ]}
      >
        {leftIcon ? (
          <Ionicons name={leftIcon} size={19} color={isOpen ? theme.primary : theme.icon} style={styles.iconLeft} />
        ) : null}
        <Text
          style={[type.body, styles.value, { color: muted ? theme.textMuted : theme.text }]}
          numberOfLines={1}
        >
          {shown}
        </Text>
        {disabled ? null : (
          <Ionicons name={isOpen ? 'chevron-up' : 'chevron-down'} size={18} color={isOpen ? theme.primary : theme.icon} />
        )}
      </Pressable>

      {isOpen ? (
        <View
          style={[
            styles.list,
            { borderColor: theme.primary, backgroundColor: theme.surface, borderBottomLeftRadius: radius.md, borderBottomRightRadius: radius.md },
          ]}
        >
          <ScrollView nestedScrollEnabled keyboardShouldPersistTaps="handled" style={styles.scroll}>
            {clearLabel ? (
              <Option label={clearLabel} selected={!value} onPress={() => pick('')} theme={theme} type={type} italic />
            ) : null}
            {choices.map((opt) => (
              <Option key={opt} label={opt} selected={opt === value} onPress={() => pick(opt)} theme={theme} type={type} />
            ))}
          </ScrollView>
        </View>
      ) : null}
    </View>
  );
};

function Option({ label, selected, onPress, theme, type, italic }) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityState={{ selected }}
      style={({ pressed }) => [
        styles.option,
        { borderTopColor: theme.border },
        selected && { backgroundColor: theme.primaryLight },
        pressed && !selected && { backgroundColor: theme.background },
      ]}
    >
      <Text
        style={[
          selected ? type.bodyStrong : type.body,
          { color: selected ? theme.primary : italic ? theme.textSecondary : theme.text, flex: 1 },
        ]}
        numberOfLines={1}
      >
        {label}
      </Text>
      {selected ? <Ionicons name="checkmark" size={18} color={theme.primary} /> : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  wrapper: { marginBottom: 14 },
  label: { marginBottom: 6, marginLeft: 2 },
  row: { flexDirection: 'row', alignItems: 'center', borderWidth: 1.5, paddingHorizontal: 14, minHeight: 48 },
  iconLeft: { marginRight: 10 },
  value: { flex: 1, paddingVertical: 12 },
  list: { borderWidth: 1.5, borderTopWidth: 0, overflow: 'hidden' },
  scroll: { maxHeight: 264 },
  option: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
});

export default SelectField;
