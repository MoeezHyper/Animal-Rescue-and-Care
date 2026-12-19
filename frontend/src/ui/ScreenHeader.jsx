// Screen title block (screens are header-less; put this at the top of <Screen>).
//   <ScreenHeader title="Find a Vet" subtitle="Trusted care near you" />
//   (emoji / icon / art / tone are ignored: headings are text only)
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
import { useTheme } from '../context/ThemeContext';
import { Mascot } from './Mascot';
import { AnimatedPressable, usePressScale } from './motion';

export function BackButton({ onPress, label = 'Back', style }) {
  const { theme, type } = useTheme();
  const { animatedStyle, handlers } = usePressScale(0.95, false, { opacityTo: 0.75 });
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
  art,
  mascot,
  tone = 'mint',
  back,
  onBack,
  backLabel = 'Back',
  right,
  compact = false,
  celebrate,
  style,
}) {
  const { theme, type } = useTheme();
  const navigation = useContext(NavigationContext);
  // navigation.canGoBack() is also true on a tab's first screen (tab history),
  // so only offer Back when this screen sits above another one in its own stack.
  const navState = navigation?.getState?.();
  const canGoBack = navState
    ? navState.type === 'stack' && navState.index > 0
    : !!navigation?.canGoBack?.();
  const showBack = back ?? (!!onBack || canGoBack);
  const handleBack = onBack || (() => navigation && navigation.goBack());
  // Headings are text only: emoji, icon, art, tone and celebrate are still
  // accepted so older call sites keep working, but nothing is drawn.

  if (compact) {
    return (
      <View style={[styles.compactRow, style]}>
        {showBack ? <BackButton onPress={handleBack} label={null} /> : null}
        <Text style={[type.h3, styles.compactTitle, { color: theme.text }]} numberOfLines={1} accessibilityRole="header">
          {title}
        </Text>
        {right ? <View style={styles.right}>{right}</View> : <View style={styles.compactSpacer} />}
      </View>
    );
  }

  return (
    // Tab pages have no Back row: give the title the same breathing room below
    // the status bar that the Back button gives pushed screens.
    <View style={[styles.wrap, !(showBack || right) && styles.wrapNoTopRow, style]}>
      {showBack || right ? (
        <View style={styles.topRow}>
          {showBack ? <BackButton onPress={handleBack} label={backLabel} /> : <View />}
          {right ? <View style={styles.right}>{right}</View> : null}
        </View>
      ) : null}
      {/* No entrance of its own: the stack transition already moves the header. */}
      <View style={styles.titleRow}>
        <View style={styles.titles}>
          {/* Same size on every page: long titles shrink a little instead of
              wrapping, and the subtitle stays a quiet one- or two-liner. */}
          <Text
            style={[type.h1, { color: theme.text }]}
            numberOfLines={1}
            adjustsFontSizeToFit
            minimumFontScale={0.8}
            accessibilityRole="header"
          >
            {title}
          </Text>
          {subtitle ? (
            <Text
              style={[type.small, { color: theme.textSecondary, marginTop: 2 }]}
              numberOfLines={1}
              adjustsFontSizeToFit
              minimumFontScale={0.85}
            >
              {subtitle}
            </Text>
          ) : null}
        </View>
        {mascot ? <Mascot name={mascot} size={64} animated={false} /> : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { marginBottom: 16 },
  wrapNoTopRow: { marginTop: 28 },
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
  titles: { flex: 1 },
  compactRow: { flexDirection: 'row', alignItems: 'center', gap: 12, marginBottom: 14, minHeight: 40 },
  compactTitle: { flex: 1, textAlign: 'center' },
  compactSpacer: { width: 36 },
});

export default ScreenHeader;
