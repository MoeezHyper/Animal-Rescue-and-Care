// Screen title block (screens are header-less; put this at the top of <Screen>).
//   <ScreenHeader title="Find a Vet" emoji="🩺" subtitle="Trusted care near you" />
//   <ScreenHeader title="Reports" icon="megaphone" tone="rose" />   (Ionicons glyph instead of an emoji)
//   <ScreenHeader title="Pet Details" compact />                       small inline title
//   <ScreenHeader title="My Pets" back={false} right={<IconButton name="add" accessibilityLabel="Add pet" onPress={…} />} />
//   <ScreenHeader title="Nutrition" mascot="bowl" subtitle="Healthy tummies, happy pets" />
//   <ScreenHeader title="Report" onBack={() => navigation.navigate('Dashboard')} />
//
// Back button ("‹ Back" pill) shows automatically when this screen is above
// another one in its stack (not on a tab's first screen); force with
// back={true|false}; customise with onBack / backLabel.
import React, { useContext } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { NavigationContext } from '@react-navigation/native';
import Animated from 'react-native-reanimated';
import { useTheme } from '../context/ThemeContext';
import { Mascot } from './Mascot';
import { AnimatedPressable, enteringFor, usePressScale } from './motion';

const HEADER_ENTERING = enteringFor(0);

export function BackButton({ onPress, label = 'Back', style }) {
  const { theme, type } = useTheme();
  const { animatedStyle, handlers } = usePressScale(0.94, false, { opacityTo: 0.75 });
  return (
    <AnimatedPressable
      onPress={onPress}
      {...handlers}
      hitSlop={10}
      accessibilityRole="button"
      accessibilityLabel="Go back"
      style={[styles.back, { backgroundColor: theme.surface, borderColor: theme.border }, animatedStyle, style]}
    >
      <Ionicons name="chevron-back" size={18} color={theme.primary} />
      {label ? <Text style={[type.smallStrong, { color: theme.primary }]}>{label}{' '}</Text> : null}
    </AnimatedPressable>
  );
}

export function ScreenHeader({
  title,
  subtitle,
  emoji,
  icon,
  mascot,
  tone = 'mint',
  back,
  onBack,
  backLabel = 'Back',
  right,
  compact = false,
  style,
}) {
  const { theme, type, radius } = useTheme();
  const navigation = useContext(NavigationContext);
  // navigation.canGoBack() is also true on a tab's first screen (tab history),
  // so only offer Back when this screen sits above another one in its own stack.
  const navState = navigation?.getState?.();
  const canGoBack = navState
    ? navState.type === 'stack' && navState.index > 0
    : !!navigation?.canGoBack?.();
  const showBack = back ?? (!!onBack || canGoBack);
  const handleBack = onBack || (() => navigation && navigation.goBack());
  const p = theme.pastel[tone] || theme.pastel.mint;

  if (compact) {
    return (
      <View style={[styles.compactRow, style]}>
        {showBack ? <BackButton onPress={handleBack} label={null} /> : null}
        <Text style={[type.h3, styles.compactTitle, { color: theme.text }]} numberOfLines={1} accessibilityRole="header">
          {emoji ? `${emoji} ` : ''}
          {title}
        </Text>
        {right ? <View style={styles.right}>{right}</View> : <View style={styles.compactSpacer} />}
      </View>
    );
  }

  return (
    <View style={[styles.wrap, style]}>
      {showBack || right ? (
        <View style={styles.topRow}>
          {showBack ? <BackButton onPress={handleBack} label={backLabel} /> : <View />}
          {right ? <View style={styles.right}>{right}</View> : null}
        </View>
      ) : null}
      <Animated.View entering={HEADER_ENTERING} style={styles.titleRow}>
        {icon ? (
          <View style={[styles.emojiBubble, { backgroundColor: p.bg, borderRadius: radius.md }]}>
            <Ionicons name={icon} size={24} color={p.fg} />
          </View>
        ) : emoji ? (
          <View style={[styles.emojiBubble, { backgroundColor: p.bg, borderRadius: radius.md }]}>
            <Text style={styles.emoji}>{emoji}</Text>
          </View>
        ) : null}
        <View style={styles.titles}>
          <Text style={[type.h1, { color: theme.text }]} accessibilityRole="header">
            {title}
          </Text>
          {subtitle ? (
            <Text style={[type.body, { color: theme.textSecondary, marginTop: 2 }]}>{subtitle}</Text>
          ) : null}
        </View>
        {mascot ? <Mascot name={mascot} size={64} animated={false} /> : null}
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { marginBottom: 16 },
  topRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 14 },
  back: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
    paddingVertical: 7,
    paddingLeft: 8,
    paddingRight: 12,
    borderRadius: 999,
    borderWidth: 1,
    alignSelf: 'flex-start',
    minHeight: 36,
  },
  right: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  emojiBubble: { width: 48, height: 48, alignItems: 'center', justifyContent: 'center' },
  emoji: { fontSize: 24 },
  titles: { flex: 1 },
  compactRow: { flexDirection: 'row', alignItems: 'center', gap: 12, marginBottom: 14, minHeight: 40 },
  compactTitle: { flex: 1, textAlign: 'center' },
  compactSpacer: { width: 36 },
});

export default ScreenHeader;
