// Shared UI building blocks for the AI health-check screens (emotion / eye /
// breed). Pure presentation: no API calls, no navigation decisions.
//
//   <AiSpeciesChoiceScreen …/>   cat / dog picker used by the 3 selection screens
//   <ImageDropZone …/>           dashed photo drop zone + preview + scan sweep
//   <MicButton …/>               big record button with a pulse while recording
//   <Waveform playing />         audio preview bars (bounce while playing)
//   <AnalyzingCard label />      paw loader card shown while the AI works
//   <AiNoticeCard …/>            friendly mismatch / no-detection card with mascot
//   <ResultCard>, <ResultHero/>  animated result reveal
//   <ScoreBar …/>                labelled animated confidence bar
//   <TipBox/>, <InfoNote/>       advice box and small disclaimer row
//   <OnDeviceBadge/>             marks a result computed on the phone
//   <UnsavedNote/>               on-device result that couldn't be saved (offline)
//   <SaveStatusNote …/>          background save of an on-device result (saving / saved / offline / failed)
//   <PendingSyncBadge state/>    "Waiting to sync" marker in history lists
import React, { useEffect } from "react";
import { Image, StyleSheet, Text, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import Animated, {
  Easing,
  FadeIn,
  ReduceMotion,
  cancelAnimation,
  interpolate,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withDelay,
  withRepeat,
  withSequence,
  withTiming,
} from "react-native-reanimated";
import { useTheme } from "../../context/ThemeContext";
import { isRateLimited } from "../../utils/rateLimit";
import {
  AnimatedPressable,
  Badge,
  Button,
  Card,
  FadeInView,
  Mascot,
  PawIcon,
  PawLoader,
  PawSpinner,
  ProgressBar,
  Screen,
  ScreenHeader,
  SuccessBurst,
  enter,
  fadeIn,
  hexToRgba,
  popCute,
  useLoopActive,
  usePressScale,
} from "../../ui";

// ─── Confidence helpers (0..1 in) ───────────────────────────────────────────
export const confTone = (fraction) => (fraction >= 0.8 ? "mint" : fraction >= 0.6 ? "butter" : "rose");
export const confLabel = (fraction) => (fraction >= 0.8 ? "High" : fraction >= 0.6 ? "Medium" : "Low");

// Two gentle bobs on mount, then rest (no endless loops).
function useBob(cycles = 2, enabled = true) {
  const reduceMotion = useReducedMotion();
  const v = useSharedValue(0);
  useEffect(() => {
    if (!enabled || reduceMotion) return undefined;
    v.value = withDelay(
      300,
      withRepeat(
        withSequence(
          withTiming(1, { duration: 900, easing: Easing.inOut(Easing.sin) }),
          withTiming(0, { duration: 900, easing: Easing.inOut(Easing.sin) }),
        ),
        cycles,
        false,
      ),
    );
    return () => cancelAnimation(v);
  }, [v, cycles, enabled, reduceMotion]);
  return v;
}

// ─── Cat / dog selection screen ─────────────────────────────────────────────
// options: [{ key, emoji, title, subtitle, route, tone }]
export function AiSpeciesChoiceScreen({ navigation, route, emoji, title, subtitle, options }) {
  const { theme, type, radius, space } = useTheme();
  const passParams = route?.params || {};

  return (
    <Screen pattern>
      <ScreenHeader title={title} emoji={emoji} tone="lavender" subtitle={subtitle} />

      {options.map((opt, i) => {
        const p = theme.pastel[opt.tone] || theme.pastel.mint;
        return (
          <Card
            key={opt.key}
            index={i}
            tint={opt.tone}
            elevated={false}
            onPress={() => navigation.navigate(opt.route, passParams)}
            accessibilityLabel={opt.title}
            accessibilityHint={opt.subtitle}
            style={[styles.choiceCard, { padding: space.lg, marginVertical: space.sm }]}
          >
            <View style={[styles.choiceBubble, { backgroundColor: theme.surface, borderRadius: radius.lg }]}>
              <Text style={styles.choiceEmoji}>{opt.emoji}</Text>
            </View>
            <View style={styles.flex1}>
              <Text style={[type.title, { color: p.fg }]}>{opt.title}</Text>
              <Text style={[type.small, { color: theme.text, marginTop: 2 }]}>{opt.subtitle}</Text>
            </View>
            <View style={[styles.choiceArrow, { backgroundColor: theme.surface }]}>
              <Ionicons name="chevron-forward" size={18} color={p.fg} />
            </View>
          </Card>
        );
      })}

      <FadeInView index={options.length} style={[styles.tipRow, { marginTop: space.lg }]}>
        <PawIcon size={16} color={theme.primary} />
        <Text style={[type.small, styles.flex1, { color: theme.textSecondary }]}>
          Tip: start from a pet's profile and the result is saved to their health history automatically.
        </Text>
      </FadeInView>
    </Screen>
  );
}

// ─── Photo drop zone ────────────────────────────────────────────────────────
function ScanSweep({ height }) {
  const { theme, shadow } = useTheme();
  const t = useSharedValue(0);
  // Loops only while the screen is focused and Reduce Motion is off (battery).
  const active = useLoopActive();
  useEffect(() => {
    if (!active) {
      cancelAnimation(t);
      return undefined;
    }
    t.value = withRepeat(withTiming(1, { duration: 1500, easing: Easing.inOut(Easing.quad) }), -1, true);
    return () => cancelAnimation(t);
  }, [t, active]);
  const lineStyle = useAnimatedStyle(() => ({ transform: [{ translateY: t.value * (height - 4) }] }));
  return (
    <Animated.View
      entering={FadeIn.duration(200)}
      pointerEvents="none"
      style={[StyleSheet.absoluteFill, { backgroundColor: hexToRgba(theme.primary, 0.12) }]}
    >
      <Animated.View style={[styles.scanLine, { backgroundColor: theme.primary }, shadow.glow(theme.primary), lineStyle]} />
    </Animated.View>
  );
}

export function ImageDropZone({
  uri,
  placeholderEmoji = "🐾",
  label = "No image selected",
  hint = "Tap here to choose a photo from your gallery",
  onPress,
  disabled = false,
  scanning = false,
  tone = "lavender",
}) {
  const { theme, type, radius } = useTheme();
  const p = theme.pastel[tone] || theme.pastel.lavender;
  const { animatedStyle, handlers } = usePressScale(0.98, disabled);
  const bob = useBob(2, !uri);
  const bobStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: -bob.value * 4 }, { rotate: `${bob.value * -2}deg` }],
  }));
  const HEIGHT = 240;

  if (uri) {
    return (
      <AnimatedPressable
        onPress={onPress}
        disabled={disabled}
        {...handlers}
        accessibilityRole="button"
        accessibilityLabel="Selected photo. Tap to choose a different photo from your gallery"
        style={[styles.zoneOuter, animatedStyle]}
      >
        <Animated.View
          key={uri}
          entering={fadeIn(0, 200)}
          style={[styles.previewWrap, { height: HEIGHT, borderRadius: radius.lg, borderColor: theme.border }]}
        >
          <Image source={{ uri }} style={StyleSheet.absoluteFill} resizeMode="cover" />
          {scanning ? <ScanSweep height={HEIGHT} /> : null}
          <View style={[styles.previewPill, { backgroundColor: theme.surface }]}>
            <Ionicons name={scanning ? "sparkles" : "images-outline"} size={13} color={theme.primary} />
            <Text style={[type.caption, { color: theme.text }]}>{scanning ? "Analyzing…" : "Tap to change"}{' '}</Text>
          </View>
        </Animated.View>
      </AnimatedPressable>
    );
  }

  return (
    <AnimatedPressable
      onPress={onPress}
      disabled={disabled}
      {...handlers}
      accessibilityRole="button"
      accessibilityLabel={`${label}. ${hint}`}
      style={[
        styles.zoneOuter,
        styles.dropZone,
        {
          height: HEIGHT - 40,
          borderRadius: radius.lg,
          backgroundColor: p.bg,
          borderColor: hexToRgba(p.fg, 0.45),
        },
        animatedStyle,
      ]}
    >
      <Animated.View style={[styles.dropBubble, { backgroundColor: theme.surface }, bobStyle]}>
        <Text style={styles.dropEmoji}>{placeholderEmoji}</Text>
        <View style={[styles.dropPlus, { backgroundColor: theme.primary, borderColor: theme.surface }]}>
          <Ionicons name="add" size={14} color={theme.onPrimary} />
        </View>
      </Animated.View>
      <Text style={[type.title, { color: p.fg, marginTop: 14 }]}>{label}{' '}</Text>
      <Text style={[type.small, { color: theme.textSecondary, marginTop: 2, textAlign: "center" }]}>
        {hint}
      </Text>
    </AnimatedPressable>
  );
}

// ─── Microphone button ──────────────────────────────────────────────────────
function PulseRing({ active, delay, color, size }) {
  const reduceMotion = useReducedMotion();
  const t = useSharedValue(1);
  useEffect(() => {
    if (active && !reduceMotion) {
      t.value = 0;
      t.value = withDelay(delay, withRepeat(withTiming(1, { duration: 1600, easing: Easing.out(Easing.quad) }), -1, false));
    } else {
      cancelAnimation(t);
      t.value = withTiming(1, { duration: 200 });
    }
    return () => cancelAnimation(t);
  }, [active, delay, t, reduceMotion]);
  const style = useAnimatedStyle(() => ({
    opacity: interpolate(t.value, [0, 1], [0.4, 0]),
    transform: [{ scale: interpolate(t.value, [0, 1], [1, 1.75]) }],
  }));
  return (
    <Animated.View
      pointerEvents="none"
      style={[styles.ring, { width: size, height: size, borderRadius: size / 2, backgroundColor: color }, style]}
    />
  );
}

export function MicButton({ recording, onPress, disabled, accessibilityLabel, size = 104 }) {
  const { theme, shadow } = useTheme();
  const { animatedStyle, handlers } = usePressScale(0.94, disabled);
  const bg = recording ? theme.error : theme.primary;
  const fg = recording ? theme.onError : theme.onPrimary;
  return (
    <View style={[styles.micWrap, { width: size * 1.8, height: size * 1.8 }]}>
      <PulseRing active={recording} delay={0} color={bg} size={size} />
      <PulseRing active={recording} delay={800} color={bg} size={size} />
      <AnimatedPressable
        onPress={onPress}
        disabled={disabled}
        {...handlers}
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel}
        accessibilityState={{ disabled: !!disabled }}
        style={[
          styles.micBtn,
          { width: size, height: size, borderRadius: size / 2, backgroundColor: bg },
          !disabled && shadow.glow(bg),
          disabled && { opacity: 0.5 },
          animatedStyle,
        ]}
      >
        <Ionicons name={recording ? "stop" : "mic"} size={size * 0.42} color={fg} />
      </AnimatedPressable>
    </View>
  );
}

// ─── Waveform ───────────────────────────────────────────────────────────────
const BAR_COUNT = 30;
const BAR_HEIGHTS = Array.from({ length: BAR_COUNT }, (_, i) =>
  Math.round(8 + Math.abs(Math.sin(i * 1.7) * 14 + Math.sin(i * 0.6) * 6)),
);

function WaveBar({ t, on, index, height, color }) {
  const style = useAnimatedStyle(() => {
    const wobble = 0.45 + 0.55 * Math.abs(Math.sin(t.value * Math.PI * 2 + index * 0.55));
    return { transform: [{ scaleY: 1 + on.value * (wobble - 1) }] };
  });
  return <Animated.View style={[styles.waveBar, { height, backgroundColor: color }, style]} />;
}

export function Waveform({ playing, color }) {
  const t = useSharedValue(0);
  const on = useSharedValue(0);
  // The bars loop only while the screen is focused and Reduce Motion is off;
  // otherwise they rest flat even while audio plays.
  const loopActive = useLoopActive();
  const bouncing = playing && loopActive;
  useEffect(() => {
    if (bouncing) {
      on.value = withTiming(1, { duration: 200 });
      t.value = 0;
      t.value = withRepeat(withTiming(1, { duration: 1300, easing: Easing.linear }), -1, false);
    } else {
      on.value = withTiming(0, { duration: 200, reduceMotion: ReduceMotion.System });
      cancelAnimation(t);
    }
  }, [bouncing, t, on]);
  useEffect(() => () => cancelAnimation(t), [t]);
  return (
    <View style={styles.waveRow} accessible={false} importantForAccessibility="no-hide-descendants">
      {BAR_HEIGHTS.map((h, i) => (
        // eslint-disable-next-line react/no-array-index-key
        <WaveBar key={i} t={t} on={on} index={i} height={h} color={color} />
      ))}
    </View>
  );
}

// ─── Status cards ───────────────────────────────────────────────────────────
export function AnalyzingCard({ label, hint = "Hang tight — this usually takes a few seconds." }) {
  const { theme, type } = useTheme();
  return (
    <Animated.View entering={FadeIn.duration(220)}>
      <Card style={styles.centerCard}>
        <PawLoader size="lg" />
        <Text style={[type.bodyStrong, { color: theme.text, marginTop: 6, textAlign: "center" }]}>{label}{' '}</Text>
        <Text style={[type.small, { color: theme.textSecondary, marginTop: 2, textAlign: "center" }]}>{hint}</Text>
      </Card>
    </Animated.View>
  );
}

export function AiNoticeCard({ title, message, tip, mascot = "oops", tone = "butter" }) {
  const { theme, type, radius } = useTheme();
  const p = theme.pastel[tone] || theme.pastel.butter;
  return (
    <Animated.View entering={enter()} accessibilityRole="alert">
      <Card tint={tone} elevated={false} style={styles.noticeCard}>
        <View style={[styles.noticeMascot, { backgroundColor: theme.surface, borderRadius: radius.xl }]}>
          <Mascot name={mascot} size={64} />
        </View>
        <View style={styles.flex1}>
          <Text style={[type.title, { color: p.fg }]}>{title}</Text>
          <Text style={[type.small, { color: theme.text, marginTop: 4 }]}>{message}</Text>
          {tip ? <Text style={[type.caption, { color: p.fg, marginTop: 8 }]}>{tip}</Text> : null}
        </View>
      </Card>
    </Animated.View>
  );
}

// ─── Result reveal ──────────────────────────────────────────────────────────
export function ResultCard({ children, tone, style }) {
  const { theme } = useTheme();
  const p = tone && theme.pastel[tone];
  return (
    <Animated.View entering={enter(0, 8)}>
      <Card style={[styles.resultCard, p && { borderColor: p.border, borderWidth: 1.5 }, style]}>{children}</Card>
    </Animated.View>
  );
}

// Big centred icon bubble + title + optional badge row. `burst` plays the
// paw/heart celebration once when it turns true.
export function ResultHero({ emoji, icon, tone = "lavender", title, titleColor, kicker, children, burst = false }) {
  const { theme, type } = useTheme();
  const p = theme.pastel[tone] || theme.pastel.lavender;
  return (
    <View style={styles.hero}>
      <View style={styles.heroBubbleWrap}>
        <Animated.View
          entering={popCute(80)}
          style={[styles.heroBubble, { backgroundColor: p.bg, borderColor: p.border }]}
        >
          {emoji ? (
            <Text style={styles.heroEmoji}>{emoji}</Text>
          ) : (
            <Ionicons name={icon || "sparkles"} size={38} color={p.fg} />
          )}
        </Animated.View>
        <SuccessBurst play={burst} size={150} />
      </View>
      {kicker ? <Text style={[type.caption, { color: theme.textSecondary, marginTop: 10 }]}>{kicker}{' '}</Text> : null}
      <Animated.Text
        entering={enter(120)}
        style={[type.h1, { color: titleColor || p.fg, textAlign: "center", marginTop: kicker ? 2 : 10 }]}
      >
        {title}
      </Animated.Text>
      {children ? (
        <Animated.View entering={fadeIn(180)} style={styles.heroExtras}>
          {children}
        </Animated.View>
      ) : null}
    </View>
  );
}

// Label · animated bar · percentage.  value: 0..1
// `stacked`: label (may wrap) + percentage on one row, full-width bar below —
// for long names such as breeds or eye conditions.
export function ScoreBar({ label, value, tone = "mint", index = 0, labelWidth = 84, strong = false, stacked = false }) {
  const { theme, type } = useTheme();
  const p = theme.pastel[tone] || theme.pastel.mint;
  const pct = Math.round(Math.max(0, Math.min(1, value || 0)) * 100);
  if (stacked) {
    return (
      <FadeInView index={index} from="fade" style={styles.scoreStack}>
        <View style={styles.scoreStackHead}>
          <Text style={[strong ? type.smallStrong : type.small, styles.flex1, { color: strong ? theme.text : theme.textSecondary }]}>
            {label}
          </Text>
          <Text style={[type.caption, styles.scorePct, { color: p.fg }]}>{pct}%</Text>
        </View>
        <ProgressBar value={value} tone={tone} height={8} accessibilityLabel={`${label} ${pct}%`} />
      </FadeInView>
    );
  }
  return (
    <FadeInView index={index} from="fade" style={styles.scoreRow}>
      <Text
        style={[strong ? type.smallStrong : type.small, { width: labelWidth, color: strong ? theme.text : theme.textSecondary }]}
        numberOfLines={1}
      >
        {label}
      </Text>
      <ProgressBar value={value} tone={tone} height={8} style={styles.flex1} accessibilityLabel={`${label} ${pct}%`} />
      <Text style={[type.caption, styles.scorePct, { color: p.fg }]}>{pct}%</Text>
    </FadeInView>
  );
}

export function TipBox({ icon = "bulb-outline", tone = "butter", title, children, style }) {
  const { theme, type, radius } = useTheme();
  const p = theme.pastel[tone] || theme.pastel.butter;
  return (
    <View style={[styles.tipBox, { backgroundColor: p.bg, borderRadius: radius.md }, style]}>
      <Ionicons name={icon} size={18} color={p.fg} style={styles.tipIcon} />
      <View style={styles.flex1}>
        {title ? <Text style={[type.smallStrong, { color: p.fg, marginBottom: 2 }]}>{title}</Text> : null}
        {typeof children === "string" ? (
          <Text style={[type.small, { color: theme.text }]}>{children}</Text>
        ) : (
          children
        )}
      </View>
    </View>
  );
}

export function InfoNote({ icon = "information-circle-outline", children, style }) {
  const { theme, type } = useTheme();
  return (
    <View style={[styles.infoRow, style]}>
      <Ionicons name={icon} size={14} color={theme.textMuted} />
      <Text style={[type.caption, styles.flex1, { color: theme.textMuted }]}>{children}</Text>
    </View>
  );
}

// Subtle marker for a result the phone computed itself (result.engine === "device").
export function OnDeviceBadge({ result, style }) {
  if (result?.engine !== "device") return null;
  return <Badge label="On-device" tone="sky" icon="phone-portrait-outline" size="sm" style={style} />;
}

// The phone analysed the file but the backend was unreachable (or asked to
// slow down: 429), so the scan isn't in the history. `error`: the save error.
export function UnsavedNote({ error, style }) {
  if (isRateLimited(error)) {
    return (
      <InfoNote icon="time-outline" style={style}>
        Analysed on this device, but not saved to your history (too many requests just now — please wait a moment
        before scanning again).
      </InfoNote>
    );
  }
  return (
    <InfoNote icon="cloud-offline-outline" style={style}>
      Analysed on this device, but not saved to your history (no connection).
    </InfoNote>
  );
}

// Save status of an on-device result that is being stored in the background
// (services/scanSync). `state`: saving | offline | auth | failed | saved |
// dropped | discarded. Labels can be tailored (e.g. the breed screen).
const SAVE_LOOK = {
  saving: { icon: null, bg: "surfaceAlt", fg: "textSecondary" },
  offline: { icon: "cloud-offline-outline", bg: "warningSoft", fg: "text" },
  auth: { icon: "person-circle-outline", bg: "warningSoft", fg: "text" },
  failed: { icon: "alert-circle-outline", bg: "errorSoft", fg: "text" },
  dropped: { icon: "alert-circle-outline", bg: "errorSoft", fg: "text" },
  saved: { icon: "checkmark-circle", bg: "successSoft", fg: "text" },
  discarded: { icon: "trash-outline", bg: "surfaceAlt", fg: "textMuted" },
};

export function SaveStatusNote({
  state,
  message,
  onRetry,
  onDiscard,
  savedLabel = "Saved to history",
  savingLabel = "Saving to history…",
  offlineLabel = "Will save to history when you're back online",
  style,
}) {
  const { theme, type, radius } = useTheme();
  const look = SAVE_LOOK[state];
  if (!look) return null;
  const label = {
    saving: savingLabel,
    offline: offlineLabel,
    auth: "Will save to history after you sign in again",
    failed: "Couldn't save to history",
    dropped: message ? `Couldn't save to history: ${message}` : "Couldn't save to history",
    saved: savedLabel,
    discarded: "Not saved — discarded",
  }[state];
  const iconColor = state === "saved" ? theme.success : state === "failed" || state === "dropped" ? theme.error
    : state === "discarded" ? theme.textMuted : theme.warning;
  const showRetry = (state === "offline" || state === "failed") && onRetry;
  const showDiscard = state === "failed" && onDiscard;
  return (
    <Animated.View
      key={state}
      entering={fadeIn(0, 160)}
      accessibilityLiveRegion="polite"
      style={[styles.saveRow, { backgroundColor: theme[look.bg], borderRadius: radius.md }, style]}
    >
      <View style={styles.saveHead}>
        {look.icon ? (
          <Ionicons name={look.icon} size={16} color={iconColor} />
        ) : (
          <PawSpinner size={14} color={theme.primary} />
        )}
        <Text style={[type.smallStrong, styles.flex1, { color: theme[look.fg] }]}>{label}</Text>
      </View>
      {showRetry || showDiscard ? (
        <View style={styles.saveActions}>
          {showRetry ? <Button title="Retry" icon="refresh" size="sm" variant="soft" onPress={onRetry} /> : null}
          {showDiscard ? <Button title="Discard" icon="trash-outline" size="sm" variant="secondary" onPress={onDiscard} /> : null}
        </View>
      ) : null}
    </Animated.View>
  );
}

// History-list marker for a scan whose background save hasn't finished
// (state from services/scanSync describeSaveState).
export function PendingSyncBadge({ state, style }) {
  const failed = state === "failed";
  return (
    <Badge
      label={failed ? "Not saved yet" : state === "saving" ? "Saving…" : "Waiting to sync"}
      status={failed ? "failed" : "pending"}
      icon={failed ? "alert-circle-outline" : "cloud-upload-outline"}
      size="sm"
      style={[styles.pendingBadge, style]}
    />
  );
}

// Thin "or" divider between two actions.
export function OrDivider() {
  const { theme, type } = useTheme();
  return (
    <View style={styles.orRow}>
      <View style={[styles.orLine, { backgroundColor: theme.border }]} />
      <Text style={[type.caption, { color: theme.textMuted }]}>or{' '}</Text>
      <View style={[styles.orLine, { backgroundColor: theme.border }]} />
    </View>
  );
}

// Small press-scaled round button (play / stop in the audio preview).
export function RoundIconButton({ name, onPress, color, iconColor, size = 48, accessibilityLabel }) {
  const { animatedStyle, handlers } = usePressScale(0.94);
  return (
    <AnimatedPressable
      onPress={onPress}
      {...handlers}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      style={[styles.roundBtn, { width: size, height: size, borderRadius: size / 2, backgroundColor: color }, animatedStyle]}
    >
      <Ionicons name={name} size={size * 0.44} color={iconColor} />
    </AnimatedPressable>
  );
}

const styles = StyleSheet.create({
  flex1: { flex: 1 },

  // species choice
  choiceCard: { flexDirection: "row", alignItems: "center", gap: 14 },
  choiceBubble: { width: 60, height: 60, alignItems: "center", justifyContent: "center" },
  choiceEmoji: { fontSize: 32 },
  choiceArrow: { width: 34, height: 34, borderRadius: 17, alignItems: "center", justifyContent: "center" },
  tipRow: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 4 },

  // drop zone
  zoneOuter: { marginVertical: 8 },
  dropZone: { borderWidth: 2, borderStyle: "dashed", alignItems: "center", justifyContent: "center", paddingHorizontal: 24 },
  dropBubble: { width: 84, height: 84, borderRadius: 42, alignItems: "center", justifyContent: "center" },
  dropEmoji: { fontSize: 42 },
  dropPlus: {
    position: "absolute",
    right: -2,
    bottom: -2,
    width: 28,
    height: 28,
    borderRadius: 14,
    borderWidth: 3,
    alignItems: "center",
    justifyContent: "center",
  },
  previewWrap: { overflow: "hidden", borderWidth: 1 },
  previewPill: {
    position: "absolute",
    right: 10,
    bottom: 10,
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
  },
  scanLine: { position: "absolute", left: 0, right: 0, top: 0, height: 4, borderRadius: 2 },

  // mic
  micWrap: { alignItems: "center", justifyContent: "center", alignSelf: "center" },
  ring: { position: "absolute" },
  micBtn: { alignItems: "center", justifyContent: "center" },

  // waveform
  waveRow: { flex: 1, height: 32, flexDirection: "row", alignItems: "center", justifyContent: "space-between", overflow: "hidden" },
  waveBar: { width: 3, borderRadius: 2 },

  // cards
  centerCard: { alignItems: "center", paddingVertical: 24 },
  noticeCard: { flexDirection: "row", alignItems: "center", gap: 14 },
  noticeMascot: { width: 76, height: 76, alignItems: "center", justifyContent: "center" },
  resultCard: { padding: 20 },
  hero: { alignItems: "center", marginBottom: 8 },
  heroBubbleWrap: { alignItems: "center", justifyContent: "center" },
  heroBubble: { width: 92, height: 92, borderRadius: 46, borderWidth: 1.5, alignItems: "center", justifyContent: "center" },
  heroEmoji: { fontSize: 46 },
  heroExtras: { flexDirection: "row", flexWrap: "wrap", justifyContent: "center", alignItems: "center", gap: 8, marginTop: 8 },
  scoreRow: { flexDirection: "row", alignItems: "center", gap: 10, marginBottom: 10 },
  scorePct: { width: 40, textAlign: "right" },
  scoreStack: { marginBottom: 10 },
  scoreStackHead: { flexDirection: "row", alignItems: "flex-start", gap: 10, marginBottom: 6 },
  tipBox: { flexDirection: "row", gap: 10, padding: 12 },
  tipIcon: { marginTop: 1 },
  infoRow: { flexDirection: "row", alignItems: "center", gap: 6, marginTop: 14 },
  saveRow: { padding: 10, marginTop: 14, gap: 8 },
  pendingBadge: { alignSelf: "flex-start" },
  saveHead: { flexDirection: "row", alignItems: "center", gap: 8 },
  saveActions: { flexDirection: "row", gap: 8, flexWrap: "wrap" },
  orRow: { flexDirection: "row", alignItems: "center", gap: 10, marginVertical: 12 },
  orLine: { flex: 1, height: StyleSheet.hairlineWidth },
  roundBtn: { alignItems: "center", justifyContent: "center" },
});
