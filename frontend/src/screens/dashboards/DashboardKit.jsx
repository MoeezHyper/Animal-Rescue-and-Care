// Small dashboard-only building blocks shared by the role home screens
// (User / Vet / NGO / Admin) and the admin analytics screens. Composed from
// the design system in src/ui; nothing here talks to the API.
import React, { useEffect, useRef, useState } from 'react';
import { StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { Ionicons, MaterialCommunityIcons } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import Animated, { FadeInDown, ZoomIn } from 'react-native-reanimated';
import { useTheme } from '../../context/ThemeContext';
import {
  AnimatedPressable,
  Badge,
  Mascot,
  PawIcon,
  enteringFor,
  hexToRgba,
  usePressScale,
} from '../../ui';
import { statusMeta } from '../../utils/vaccineFormat';

// Time-of-day greeting for the hero banners.
export function greetingFor(date = new Date()) {
  const h = date.getHours();
  if (h >= 5 && h < 12) return { text: 'Good morning', emoji: '☀️' };
  if (h >= 12 && h < 17) return { text: 'Good afternoon', emoji: '🌤️' };
  if (h >= 17 && h < 21) return { text: 'Good evening', emoji: '🌇' };
  return { text: 'Hello, night owl', emoji: '🌙' };
}

// One-off count-up for a number on first mount (later changes snap), the same
// approach StatCard uses. Non-numbers pass straight through.
export function useCountUp(target, duration = 700) {
  const numeric = typeof target === 'number' && Number.isFinite(target);
  const [shown, setShown] = useState(numeric ? 0 : target);
  const done = useRef(!numeric);

  useEffect(() => {
    if (!numeric || done.current) {
      setShown(target);
      return undefined;
    }
    let raf;
    const start = Date.now();
    const tick = () => {
      const t = Math.min(1, (Date.now() - start) / duration);
      const eased = 1 - (1 - t) ** 3;
      setShown(Math.round(target * eased));
      if (t < 1) raf = requestAnimationFrame(tick);
      else done.current = true;
    };
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      done.current = true;
    };
  }, [target, numeric, duration]);

  return shown;
}

// Green gradient welcome banner: kicker (greeting), big title (name),
// subtitle, optional role pill, and a mascot in a soft bubble.
export function DashboardHero({ kicker, title, subtitle, mascot = 'dog', badge, style }) {
  const { theme, type, radius, shadow } = useTheme();
  const on = theme.onPrimary;

  return (
    <Animated.View
      entering={FadeInDown.springify().damping(18)}
      style={[styles.heroWrap, { borderRadius: radius.xl }, shadow.glow(theme.primary), style]}
    >
      {/* Dark end under the text column (white on primaryDark is ~5:1 in light
          mode), brightening towards the mascot on the right. */}
      <LinearGradient
        colors={[theme.primaryDark, theme.primary]}
        locations={[0.55, 1]}
        start={{ x: 0, y: 0.5 }}
        end={{ x: 1, y: 0.5 }}
        style={[styles.hero, { borderRadius: radius.xl }]}
      >
        {/* decorative paw prints */}
        <View pointerEvents="none" style={[styles.decoA, { opacity: 0.14 }]}>
          <PawIcon size={86} color={on} />
        </View>
        <View pointerEvents="none" style={[styles.decoB, { opacity: 0.1 }]}>
          <PawIcon size={34} color={on} />
        </View>

        <View style={styles.heroRow}>
          <View style={styles.heroTexts}>
            {kicker ? <Text style={[type.smallStrong, { color: on }]}>{kicker}</Text> : null}
            <Text style={[type.h1, { color: on }]} numberOfLines={2} accessibilityRole="header">
              {title}
            </Text>
            {subtitle ? <Text style={[type.small, { color: on, marginTop: 4 }]}>{subtitle}</Text> : null}
            {badge ? (
              <View style={[styles.heroBadge, { backgroundColor: hexToRgba(on, 0.16), borderRadius: radius.pill }]}>
                {badge.icon ? <Ionicons name={badge.icon} size={13} color={on} /> : null}
                <Text style={[type.caption, { color: on }]}>{badge.label}{' '}</Text>
              </View>
            ) : null}
          </View>
          {mascot ? (
            <Animated.View
              entering={ZoomIn.delay(160).springify().damping(14)}
              style={[styles.mascotBubble, { backgroundColor: hexToRgba(on, 0.18) }]}
            >
              <Mascot name={mascot} size={76} />
            </Animated.View>
          ) : null}
        </View>
      </LinearGradient>
    </Animated.View>
  );
}

// Quick-action tile: icon in a soft pastel circle + label, springs on press.
//   layout="grid"  icon above a centred label (3-up grids)
//   layout="row"   icon left, label (+ caption) right (2-up grids)
// Put it in a sized wrapper via `style` (e.g. { width: '33.333%', padding: 6 }).
export function QuickActionTile({
  icon,
  family = 'ion',
  label,
  caption,
  tone = 'mint',
  onPress,
  index,
  layout = 'grid',
  style,
}) {
  const { theme, type, radius, shadow } = useTheme();
  const { animatedStyle, handlers } = usePressScale(0.94);
  const p = theme.pastel[tone] || theme.pastel.mint;
  const Icon = family === 'mci' ? MaterialCommunityIcons : Ionicons;
  const row = layout === 'row';
  // On narrow phones a 2-up row tile is ~155dp wide: stack the bubble above
  // the text so labels like "All Appointments" get the full tile width.
  const { width } = useWindowDimensions();
  const stacked = row && width < 380;

  return (
    <Animated.View entering={index == null ? undefined : enteringFor(index, { from: 'zoom' })} style={style}>
      <AnimatedPressable
        onPress={onPress}
        {...handlers}
        accessibilityRole="button"
        accessibilityLabel={label}
        style={[
          row ? (stacked ? styles.tileStacked : styles.tileRow) : styles.tileGrid,
          { backgroundColor: theme.card, borderColor: theme.border, borderRadius: radius.lg },
          shadow.sm,
          animatedStyle,
        ]}
      >
        <View style={[row ? styles.bubbleSm : styles.bubble, { backgroundColor: p.bg, borderRadius: radius.md }]}>
          <Icon name={icon} size={row ? 20 : 24} color={p.fg} />
        </View>
        {row ? (
          <View style={stacked ? styles.stackedTexts : styles.flex}>
            <Text style={[type.smallStrong, { color: theme.text }]} numberOfLines={2}>
              {label}
            </Text>
            {caption ? (
              <Text style={[type.caption, { color: theme.textSecondary }]} numberOfLines={2}>
                {caption}
              </Text>
            ) : null}
          </View>
        ) : (
          <Text style={[type.caption, styles.gridLabel, { color: theme.text }]} numberOfLines={2}>
            {label}{' '}
          </Text>
        )}
      </AnimatedPressable>
    </Animated.View>
  );
}

// Pressable region inside a non-pressable Card (keeps the Card's buttons
// individually reachable by screen readers).
export function PressableArea({ children, onPress, accessibilityLabel, style }) {
  const { animatedStyle, handlers } = usePressScale(0.98);
  return (
    <AnimatedPressable
      onPress={onPress}
      {...handlers}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      style={[style, animatedStyle]}
    >
      {children}
    </AnimatedPressable>
  );
}

// Theme-aware vaccine status pill (same labels as VaccineStatusBadge, but
// pastel colours that also work in dark mode).
const VACCINE_TONES = { overdue: 'rose', due_soon: 'butter', upcoming: 'sky', up_to_date: 'mint' };

export function VaccineBadge({ status }) {
  const label = statusMeta(status).label.toUpperCase();
  const tone = VACCINE_TONES[status];
  return tone ? <Badge label={label} tone={tone} dot size="sm" /> : <Badge label={label} status="closed" dot size="sm" />;
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  heroWrap: { marginBottom: 18 },
  hero: { padding: 20, overflow: 'hidden' },
  decoA: { position: 'absolute', right: -14, bottom: -22, transform: [{ rotate: '-24deg' }] },
  decoB: { position: 'absolute', left: '46%', top: 10, transform: [{ rotate: '18deg' }] },
  heroRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  heroTexts: { flex: 1 },
  heroBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: 5,
    marginTop: 10,
    paddingVertical: 4,
    paddingHorizontal: 10,
  },
  mascotBubble: { width: 92, height: 92, borderRadius: 46, alignItems: 'center', justifyContent: 'center' },
  tileGrid: {
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    paddingVertical: 14,
    paddingHorizontal: 6,
    minHeight: 108,
    gap: 8,
  },
  tileRow: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    paddingVertical: 12,
    paddingHorizontal: 12,
    gap: 10,
    minHeight: 64,
    flexGrow: 1,
  },
  tileStacked: {
    alignItems: 'flex-start',
    borderWidth: 1,
    padding: 12,
    gap: 8,
    flexGrow: 1,
  },
  stackedTexts: { alignSelf: 'stretch' },
  bubble: { width: 50, height: 50, alignItems: 'center', justifyContent: 'center' },
  bubbleSm: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center' },
  gridLabel: { textAlign: 'center', minHeight: 32, textAlignVertical: 'center' },
});
