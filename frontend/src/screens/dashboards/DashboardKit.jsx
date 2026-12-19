// Small dashboard-only building blocks shared by the role home screens
// (User / Vet / NGO / Admin) and the admin analytics screens. Composed from
// the design system in src/ui; nothing here talks to the API.
import React, { useEffect, useRef, useState } from 'react';
import { StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { Ionicons, MaterialCommunityIcons } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import Animated from 'react-native-reanimated';
import { useTheme } from '../../context/ThemeContext';
import {
  AnimatedPressable,
  Avatar,
  Badge,
  Mascot,
  PawIcon,
  TabFocusBurst,
  enteringFor,
  fadeIn,
  hexToRgba,
  popCute,
  useEntranceAllowed,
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
export function useCountUp(target, duration = 500) {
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

// Mascot that best matches a pet's species (cartoon fallback for a pet with
// no photo): dog → dog, cat → cat, anything else → the brand paw.
export function mascotForSpecies(species) {
  const s = String(species || '').trim().toLowerCase();
  if (s === 'dog' || s === 'puppy') return 'dog';
  if (s === 'cat' || s === 'kitten') return 'cat';
  return 'paw';
}

// Content of the hero's round bubble: a photo (`avatar.uri`) or a mascot.
// Keyed by what it shows, so a change (e.g. pets finished loading) cross-fades
// instead of popping; the very first appearance gets the gentle cute pop.
// A photo that fails to load (broken/expired URL, offline) falls back to the
// mascot instead of Avatar's emoji glyph.
function HeroBubbleContent({ mascot, avatar, firstMount, animate }) {
  const [failedUri, setFailedUri] = useState(null);
  const photo = avatar && avatar.uri && avatar.uri !== failedUri ? avatar : null;
  const contentKey = photo ? `photo:${photo.uri}` : `mascot:${mascot}`;
  let entering;
  if (animate) entering = firstMount.current ? (photo ? fadeIn(120) : popCute(120)) : fadeIn(0, 200);
  return (
    <Animated.View key={contentKey} entering={entering} style={styles.bubbleContent}>
      {photo ? (
        <Avatar
          uri={photo.uri}
          name={photo.name}
          species={photo.species}
          size={HERO_PHOTO}
          onError={() => setFailedUri(photo.uri)}
        />
      ) : (
        <Mascot name={mascot} size={HERO_PHOTO} />
      )}
    </Animated.View>
  );
}

const HERO_PHOTO = 76;

// Green gradient welcome banner: kicker (greeting), big title (name),
// subtitle, optional role pill, and a mascot in a soft bubble.
//   avatar        { uri, name, species } shows a round photo in the bubble instead of the mascot
//   bubblePending keeps the bubble but leaves it empty (data still loading), so nothing jumps
//   onBubblePress makes the bubble a button (pass bubbleAccessibilityLabel too)
//   celebrate     FocusBurst kind ("home"): the bubble plays a one-shot hello on
//                 mount and each time the user switches back to this tab
export function DashboardHero({
  kicker,
  title,
  subtitle,
  mascot = 'dog',
  avatar,
  bubblePending = false,
  onBubblePress,
  bubbleAccessibilityLabel,
  badge,
  action,
  celebrate,
  style,
}) {
  const { theme, type, radius, shadow } = useTheme();
  const on = theme.onPrimary;
  // Fades in once on the screen's first load (no rise, no spring), never on
  // later re-mounts.
  const allowed = useEntranceAllowed();
  const firstMount = useRef(true);
  useEffect(() => {
    firstMount.current = false;
  }, []);
  const { animatedStyle, handlers } = usePressScale(0.96);
  const showBubble = !!(mascot || (avatar && avatar.uri) || bubblePending);
  const bubbleStyle = [styles.mascotBubble, { backgroundColor: hexToRgba(on, 0.18) }];
  const bubbleInner = bubblePending ? null : (
    <HeroBubbleContent mascot={mascot || 'paw'} avatar={avatar} firstMount={firstMount} animate={allowed || !firstMount.current} />
  );

  let bubble = null;
  if (showBubble && onBubblePress && !bubblePending) {
    bubble = (
      <AnimatedPressable
        onPress={onBubblePress}
        {...handlers}
        hitSlop={4}
        accessibilityRole="button"
        accessibilityLabel={bubbleAccessibilityLabel}
        style={[bubbleStyle, animatedStyle]}
      >
        {bubbleInner}
      </AnimatedPressable>
    );
  } else if (showBubble) {
    bubble = <View style={bubbleStyle}>{bubbleInner}</View>;
  }

  return (
    <Animated.View
      entering={allowed ? fadeIn(0) : undefined}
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

        {kicker || action ? (
          // Greeting on the left, the small action (notifications bell) pinned
          // to the top-right corner of the banner.
          <View style={[styles.kickerRow, action ? styles.kickerRowAction : null]}>
            <Text style={[type.smallStrong, styles.kickerText, { color: on }]} numberOfLines={1}>
              {kicker || ''}
            </Text>
            {action}
          </View>
        ) : null}
        <View style={styles.heroRow}>
          <View style={styles.heroTexts}>
            {/* The name keeps its full size and may take two lines. */}
            <Text style={[type.h1, { color: on }]} numberOfLines={2} accessibilityRole="header">
              {title}
            </Text>
            {subtitle ? (
              <Text style={[type.small, { color: on, marginTop: 4 }]} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.85}>
                {subtitle}
              </Text>
            ) : null}
            {badge ? (
              <View style={[styles.heroBadge, { backgroundColor: hexToRgba(on, 0.16), borderRadius: radius.pill }]}>
                {badge.icon ? <Ionicons name={badge.icon} size={13} color={on} /> : null}
                <Text style={[type.caption, { color: on }]}>{badge.label}{' '}</Text>
              </View>
            ) : null}
          </View>
          {celebrate && bubble ? (
            <TabFocusBurst kind={celebrate} color={on}>
              {bubble}
            </TabFocusBurst>
          ) : (
            bubble
          )}
        </View>
      </LinearGradient>
    </Animated.View>
  );
}

// Quick-action tile: icon in a soft pastel circle + label, dips on press.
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
  const { animatedStyle, handlers } = usePressScale(0.96);
  const p = theme.pastel[tone] || theme.pastel.mint;
  const Icon = family === 'mci' ? MaterialCommunityIcons : Ionicons;
  // Fade-in once on the screen's first load (staggered), never on re-mounts.
  const preset = index == null ? undefined : enteringFor(index, { from: 'fade' });
  const allowed = useEntranceAllowed(!!preset);
  const row = layout === 'row';
  // On narrow phones a 2-up row tile is ~155dp wide: stack the bubble above
  // the text so labels like "All Appointments" get the full tile width.
  const { width } = useWindowDimensions();
  const stacked = row && width < 380;

  return (
    <Animated.View entering={allowed ? preset : undefined} style={style}>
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
            {/* Two lines in total: the label and the caption get one line
                each and shrink a little rather than wrap. */}
            <Text
              style={[type.smallStrong, { color: theme.text }]}
              numberOfLines={1}
              adjustsFontSizeToFit
              minimumFontScale={0.85}
            >
              {label}
            </Text>
            {caption ? (
              <Text
                style={[type.caption, { color: theme.textSecondary }]}
                numberOfLines={1}
                adjustsFontSizeToFit
                minimumFontScale={0.85}
              >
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
  heroWrap: { marginTop: 12, marginBottom: 18 },
  hero: { padding: 20, overflow: 'hidden' },
  decoA: { position: 'absolute', right: -14, bottom: -22, transform: [{ rotate: '-24deg' }] },
  decoB: { position: 'absolute', left: '46%', top: 10, transform: [{ rotate: '18deg' }] },
  heroRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  heroTexts: { flex: 1 },
  kickerRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 4 },
  // Pull the bell a little into the corner padding so it sits top-right.
  kickerRowAction: { minHeight: 36, marginTop: -6, marginRight: -6 },
  kickerText: { flex: 1 },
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
  bubbleContent: { alignItems: 'center', justifyContent: 'center' },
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
    // Fixed (not min) height: label and caption are one line each, so every
    // tile in a grid comes out exactly the same size.
    height: 68,
  },
  tileStacked: {
    alignItems: 'flex-start',
    borderWidth: 1,
    padding: 12,
    gap: 8,
    height: 112,
  },
  stackedTexts: { alignSelf: 'stretch' },
  bubble: { width: 50, height: 50, alignItems: 'center', justifyContent: 'center' },
  bubbleSm: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center' },
  gridLabel: { textAlign: 'center', minHeight: 32, textAlignVertical: 'center' },
});
