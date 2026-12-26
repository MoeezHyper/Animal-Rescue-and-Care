// Text field with an animated focus ring, icons, hint and error text (fades in).
//   <Input label="Pet name" placeholder="e.g. Bella" value={name} onChangeText={setName} />
//   <Input label="Password" secureTextEntry value={pw} onChangeText={setPw} error={err} />
//   <Input placeholder="Search vets" leftIcon="search" value={q} onChangeText={setQ} />
//   <Input label="Notes" multiline numberOfLines={4} hint="Optional" />
// leftIcon / rightIcon: Ionicons name (string) or any element.
// Extra TextInput props (maxLength, editable, onBlur, returnKeyType…) pass through.
import React, { useEffect, useState } from 'react';
import { Platform, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import Animated, {
  interpolateColor,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import { useTheme } from '../context/ThemeContext';
import { exitFade, fadeIn, timing } from './motion';
import { notifyInputFocused } from './keyboardScroll';

const MSG_IN = fadeIn(0, 160);
const MSG_OUT = exitFade(120);
// iPhone number keypads have no return key, so they get a Done button above them.
const NUMBER_PADS = ['number-pad', 'decimal-pad', 'numeric', 'phone-pad'];

export const Input = ({
  label,
  placeholder,
  value,
  onChangeText,
  secureTextEntry = false,
  keyboardType = 'default',
  autoCapitalize = 'none',
  leftIcon,
  rightIcon,
  error,
  hint,
  multiline = false,
  numberOfLines = 1,
  style,
  inputStyle,
  onFocus,
  onBlur,
  ...rest
}) => {
  const { theme, type, radius, motion, isDark } = useTheme();
  const [focused, setFocused] = useState(false);
  const [showPass, setShowPass] = useState(false);
  const focus = useSharedValue(0);
  const hasError = !!error;
  // iOS autocorrects emails and shown passwords ("ios" -> "iOS") unless told not to.
  // iPhone's autocorrect rewrites names ("Mithu" became "Mitchum"), so there it stays on for longer notes only.
  const literal = secureTextEntry || keyboardType === 'email-address' || keyboardType === 'url'
    || (Platform.OS === 'ios' && (!multiline || autoCapitalize === 'words'));

  useEffect(() => {
    focus.value = withTiming(focused ? 1 : 0, timing(motion.duration.fast));
  }, [focused, focus, motion.duration.fast]);

  const idle = hasError ? theme.error : theme.border;
  const active = hasError ? theme.error : theme.primary;
  const ringStyle = useAnimatedStyle(() => ({
    borderColor: interpolateColor(focus.value, [0, 1], [idle, active]),
  }));
  const glowStyle = useAnimatedStyle(() => ({ opacity: focus.value }));

  const iconColor = hasError ? theme.error : focused ? theme.primary : theme.icon;
  const renderIcon = (ic) =>
    typeof ic === 'string' ? <Ionicons name={ic} size={19} color={iconColor} /> : ic;

  return (
    <View style={[styles.wrapper, style]}>
      {label ? (
        <Text style={[type.smallStrong, styles.label, { color: hasError ? theme.error : focused ? theme.primary : theme.textSecondary }]}>
          {label}
        </Text>
      ) : null}
      <View>
        <Animated.View
          pointerEvents="none"
          style={[
            StyleSheet.absoluteFill,
            styles.glow,
            { borderRadius: radius.md + 3, backgroundColor: hasError ? theme.errorSoft : theme.primaryLight },
            glowStyle,
          ]}
        />
        <Animated.View
          style={[
            styles.inputRow,
            { backgroundColor: theme.surface, borderRadius: radius.md },
            multiline && styles.multilineRow,
            ringStyle,
          ]}
        >
          {leftIcon ? <View style={[styles.iconLeft, multiline && styles.iconTop]}>{renderIcon(leftIcon)}</View> : null}
          <TextInput
            style={[
              // no lineHeight on TextInput: it misaligns text on Android
              { fontFamily: type.body.fontFamily, fontSize: type.body.fontSize },
              styles.input,
              { color: theme.text },
              multiline && { minHeight: Math.max(numberOfLines, 2) * 24, textAlignVertical: 'top' },
              inputStyle,
            ]}
            placeholder={placeholder}
            placeholderTextColor={theme.textMuted}
            // iOS can keep the caret blue unless the colour is set on focus.
            selectionColor={Platform.OS === 'ios' && !focused ? undefined : theme.primary}
            cursorColor={theme.primary}
            keyboardAppearance={isDark ? 'dark' : 'light'}
            value={value}
            onChangeText={onChangeText}
            secureTextEntry={secureTextEntry && !showPass}
            keyboardType={keyboardType}
            autoCapitalize={autoCapitalize}
            autoCorrect={literal ? false : undefined}
            spellCheck={literal ? false : undefined}
            multiline={multiline}
            numberOfLines={numberOfLines}
            inputAccessoryViewButtonLabel={NUMBER_PADS.includes(keyboardType) ? 'Done' : undefined}
            accessibilityLabel={rest.accessibilityLabel || label || placeholder}
            onFocus={(e) => {
              setFocused(true);
              notifyInputFocused();
              if (onFocus) onFocus(e);
            }}
            onBlur={(e) => {
              setFocused(false);
              if (onBlur) onBlur(e);
            }}
            {...rest}
          />
          {secureTextEntry ? (
            <Pressable
              onPress={() => setShowPass((p) => !p)}
              hitSlop={10}
              style={styles.passToggle}
              accessibilityRole="button"
              accessibilityLabel={showPass ? 'Hide password' : 'Show password'}
            >
              <Ionicons name={showPass ? 'eye-off-outline' : 'eye-outline'} size={17} color={theme.textSecondary} />
              <Text style={[type.caption, { color: theme.textSecondary }]}>{showPass ? 'Hide' : 'Show'}{' '}</Text>
            </Pressable>
          ) : null}
          {rightIcon && !secureTextEntry ? <View style={styles.iconRight}>{renderIcon(rightIcon)}</View> : null}
        </Animated.View>
      </View>
      {hasError ? (
        <Animated.View entering={MSG_IN} exiting={MSG_OUT} style={styles.msgRow}>
          <Ionicons name="alert-circle" size={14} color={theme.error} />
          <Text style={[type.caption, styles.msgFlex, { color: theme.error }]}>{error}</Text>
        </Animated.View>
      ) : hint ? (
        <Text style={[type.caption, styles.msg, { color: theme.textMuted, marginTop: 6 }]}>{hint}</Text>
      ) : null}
    </View>
  );
};

const styles = StyleSheet.create({
  wrapper: { marginBottom: 14 },
  label: { marginBottom: 6, marginLeft: 2 },
  glow: { margin: -3 },
  inputRow: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1.5,
    paddingHorizontal: 14,
    minHeight: 48,
  },
  multilineRow: { alignItems: 'flex-start', paddingVertical: 4 },
  input: { flex: 1, paddingVertical: 12 },
  iconLeft: { marginRight: 10 },
  iconTop: { marginTop: 14 },
  iconRight: { marginLeft: 8 },
  passToggle: { flexDirection: 'row', alignItems: 'center', gap: 4, marginLeft: 8, paddingVertical: 6 },
  msgRow: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 6, marginLeft: 2 },
  msg: { flexShrink: 1 },
  // flex: 1 (not flexShrink) - Android otherwise measures the text too narrow in a row
  msgFlex: { flex: 1 },
});

export default Input;
