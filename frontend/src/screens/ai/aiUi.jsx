// Shared UI building blocks for the AI health-check screens (emotion / eye /
// breed). Presentation only, plus the cached pet list for a scan's target.
//
//   <CheckIcon check/>           icon of a Mood / Eye / Breed check (screens/ai/checks.js)
//   useScanTarget(route, species) who a scan screen is checking (pet or quick check)
//   <ScanTargetBar …/>           "Checking Bella" / "Quick check" row with a Change link
//   <ResultSaveNote …/>          the one save note under a result (pet history or Quick checks)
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
import React, { useEffect, useMemo } from "react";
import { Image, Pressable, StyleSheet, Text, View } from "react-native";
import { Ionicons, MaterialCommunityIcons } from "@expo/vector-icons";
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
import { isResultRefused, petApi } from "../../api/index";
import { useCachedQuery } from "../../hooks/useCachedQuery";
import { qk, TTL } from "../../utils/queryKeys";
import { CHECKS, checkFromRouteName, openHistory, openQuickChecks, possessive } from "./checks";
import {
  AnimatedPressable,
  Avatar,
  Badge,
  Button,
  Card,
  FadeInView,
  Mascot,
  PawLoader,
  PawSpinner,
  PetFace,
  ProgressBar,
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
  placeholderArt,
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
        {placeholderArt || <Text style={styles.dropEmoji}>{placeholderEmoji}</Text>}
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
export function AnalyzingCard({ label, hint = "Hang tight, this usually takes a few seconds." }) {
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

// `action` (optional): { label, onPress, icon? } adds a small button under the
// message, e.g. "Check as a dog" on a quick check that found the other animal.
export function AiNoticeCard({ title, message, tip, mascot = "oops", tone = "butter", action }) {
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
          {action ? (
            <Button
              title={action.label}
              icon={action.icon || "swap-horizontal"}
              size="sm"
              variant="soft"
              onPress={action.onPress}
              style={styles.noticeAction}
            />
          ) : null}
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
export function ResultHero({ emoji, art, icon, tone = "lavender", title, titleColor, kicker, children, burst = false }) {
  const { theme, type } = useTheme();
  const p = theme.pastel[tone] || theme.pastel.lavender;
  return (
    <View style={styles.hero}>
      <View style={styles.heroBubbleWrap}>
        <Animated.View
          entering={popCute(80)}
          style={[styles.heroBubble, { backgroundColor: p.bg, borderColor: p.border }]}
        >
          {art ? (
            art
          ) : emoji ? (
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
// `stacked`: label (may wrap) + percentage on one row, full-width bar below -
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
  return <Badge inRow label="On-device" tone="sky" icon="phone-portrait-outline" size="sm" style={style} />;
}

// The phone analysed the file but the backend was unreachable (or asked to
// slow down: 429), so the scan isn't in the history. `error`: the save error.
export function UnsavedNote({ error, style }) {
  if (isRateLimited(error)) {
    return (
      <InfoNote icon="time-outline" style={style}>
        Analysed on this device, but not saved to your history (too many requests just now, please wait a moment
        before scanning again).
      </InfoNote>
    );
  }
  if (isResultRefused(error)) {
    return (
      <InfoNote icon="alert-circle-outline" style={style}>
        Analysed on this device, but not saved to your history. Update the app, then scan again.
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
    discarded: "Not saved: discarded",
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

// ─── Who a check is for ─────────────────────────────────────────────────────
// Icon of a Mood / Eye / Breed check, in the check's pastel colour by default.
export function CheckIcon({ check, size = 22, color }) {
  const { theme } = useTheme();
  const c = CHECKS[check];
  if (!c) return null;
  const Icon = c.iconFamily === "mci" ? MaterialCommunityIcons : Ionicons;
  return <Icon name={c.icon} size={size} color={color || theme.pastel[c.tone]?.fg || theme.primary} />;
}

const fetchPets = () => petApi.getAll().then((r) => r?.data?.pets || []);

/**
 * Who a scan screen is checking, from its route params (built by checks.js
 * petParams). A pet check has petId; a quick check has none. `species` is the
 * screen's own species ("cat" / "dog"). When only petId came in (old callers),
 * the name, species and photo come from the cached pet list.
 * Returns { petId, petName, petSpecies, petAvatar, species, isQuick, check }.
 */
export function useScanTarget(route, species) {
  const params = route?.params || {};
  const petId = params.petId ? String(params.petId) : null;
  const rawName = params.petName || "";
  const needsLookup = Boolean(petId && !rawName);
  const { data: pets } = useCachedQuery(qk.pets(), fetchPets, { ttl: TTL.pets, enabled: needsLookup });
  const pet = needsLookup && Array.isArray(pets) ? pets.find((p) => String(p.id) === petId) || null : null;
  const routeName = route?.name;
  const petSpecies = params.petSpecies || pet?.species || "";
  const petAvatar = params.petAvatar || pet?.avatar_url || null;
  const petName = petId ? rawName || pet?.name || "Your pet" : "";

  return useMemo(
    () => ({
      petId,
      petName,
      petSpecies,
      petAvatar,
      species,
      isQuick: !petId,
      check: checkFromRouteName(routeName),
    }),
    [petId, petName, petSpecies, petAvatar, species, routeName],
  );
}

// "Checking Bella" (pet) or "Quick check, not saved to a pet" (quick) with a
// Change link. `target`: a useScanTarget object.
export function ScanTargetBar({ target, onChange, disabled = false, style }) {
  const { theme, type, radius } = useTheme();
  if (!target) return null;
  const off = disabled || !onChange;
  return (
    <View style={[styles.targetBar, { backgroundColor: theme.surfaceAlt, borderRadius: radius.md }, style]}>
      {target.isQuick ? (
        <View style={[styles.targetBubble, { backgroundColor: theme.surface }]}>
          <PetFace species={target.species} size={32} />
        </View>
      ) : (
        <Avatar uri={target.petAvatar} name={target.petName} species={target.species} size={36} />
      )}
      <View style={styles.flex1}>
        <Text style={[type.bodyStrong, { color: theme.text }]} numberOfLines={1}>
          {target.isQuick ? "Quick check, not saved to a pet" : `Checking ${target.petName}`}
        </Text>
        <Text style={[type.caption, { color: theme.textSecondary }]} numberOfLines={1}>
          {target.isQuick ? `Another ${target.species}` : `Results go to ${possessive(target.petName)} health history`}
        </Text>
      </View>
      <Pressable
        onPress={onChange}
        disabled={off}
        hitSlop={8}
        accessibilityRole="button"
        accessibilityLabel="Change who this check is for"
        accessibilityState={{ disabled: off }}
        style={off ? styles.dimmed : null}
      >
        <Text style={[type.smallStrong, { color: theme.primary }]}>Change{' '}</Text>
      </Pressable>
    </View>
  );
}

// The one save note under a scan result: pet history or Quick checks.
//   response: response.data of a synchronous save, else null
//   save:     useScanSaveStatus(saveId) for a background save, else null
//   unsaved:  save error of an on-device result that couldn't be saved, or false
//   linkedPet: pet the result was added to afterwards (AttachToPetSheet), or null
//   onAddToPet(prediction): opens the Add to a pet sheet
export function ResultSaveNote({ navigation, check, target, response, save, unsaved, linkedPet, onAddToPet }) {
  const { theme, type, radius } = useTheme();
  const isBreed = check === "breed";
  const isQuick = !target?.petId;

  // 1. Analysed on the phone, not saved.
  if (unsaved) return <UnsavedNote error={unsaved} />;

  // 2. Background save still running (or stuck).
  if (save && save.state && save.state !== "saved") {
    const who = possessive(target?.petName);
    const savingLabel = isQuick
      ? "Saving to Quick checks…"
      : isBreed
        ? `Saving… ${who} breed will be updated once it's saved`
        : `Saving to ${who} health history…`;
    const offlineLabel = isQuick
      ? "Will save to Quick checks when you're back online"
      : isBreed
        ? `Will save to ${who} health history and update the breed when you're back online`
        : `Will save to ${who} health history when you're back online`;
    const showHint = isQuick && ["saving", "offline", "auth"].includes(save.state);
    return (
      <>
        <SaveStatusNote
          state={save.state}
          message={save.message}
          onRetry={save.retry}
          onDiscard={save.discard}
          savingLabel={savingLabel}
          offlineLabel={offlineLabel}
        />
        {showHint ? <InfoNote icon="paw-outline">You can add it to a pet once it's saved.</InfoNote> : null}
      </>
    );
  }

  // 3. Saved (or the server answered with a warning).
  const saved = save?.state === "saved";
  const data = response || (saved ? save.outcome?.data : null) || null;
  const prediction = data?.prediction || null;
  const warning = data?.warning || null;

  let savedPet = null;
  if (linkedPet) savedPet = linkedPet;
  else if (prediction?.pet_id) {
    savedPet = { id: prediction.pet_id, name: target?.petName, species: target?.petSpecies || target?.species };
  } else if (!data && saved && target?.petId) {
    // Saved in the background but the server answer is gone (app restarted).
    savedPet = { id: target.petId, name: target.petName, species: target.petSpecies || target.species };
  }

  const showSaved = Boolean(prediction?.id) || saved;
  if (!warning && !showSaved) return null;

  return (
    <>
      {warning ? (
        <Animated.View
          entering={fadeIn(0, 160)}
          accessibilityLiveRegion="polite"
          style={[styles.saveRow, { backgroundColor: theme.warningSoft, borderRadius: radius.md }]}
        >
          <View style={styles.saveHead}>
            <Ionicons name="alert-circle-outline" size={16} color={theme.warning} />
            <Text style={[type.small, styles.flex1, { color: theme.text }]}>{warning}</Text>
          </View>
        </Animated.View>
      ) : null}
      {showSaved ? (
        <Animated.View
          key={savedPet ? `pet-${savedPet.id}` : "quick"}
          entering={fadeIn(0, 160)}
          accessibilityLiveRegion="polite"
          style={[styles.saveRow, { backgroundColor: theme.successSoft, borderRadius: radius.md }]}
        >
          <View style={styles.saveHead}>
            <Ionicons name="checkmark-circle" size={16} color={theme.success} />
            <Text style={[type.smallStrong, styles.flex1, { color: theme.text }]}>
              {savedPet
                ? `Saved to ${possessive(savedPet.name)} health history${isBreed ? " and profile" : ""}`
                : "Saved to Quick checks"}
            </Text>
          </View>
          <View style={styles.saveActions}>
            {savedPet ? (
              <Button
                title="View history"
                icon="time-outline"
                size="sm"
                variant="soft"
                onPress={() => openHistory(navigation, { id: savedPet.id, name: savedPet.name, species: savedPet.species })}
              />
            ) : (
              <>
                <Button
                  title="See quick checks"
                  icon="flash-outline"
                  size="sm"
                  variant="soft"
                  onPress={() => openQuickChecks(navigation)}
                />
                {prediction?.id && onAddToPet ? (
                  <Button
                    title="Add to a pet"
                    icon="add-circle-outline"
                    size="sm"
                    variant="soft"
                    onPress={() =>
                      onAddToPet({ id: prediction.id, prediction_type: prediction.prediction_type, result: prediction.result })
                    }
                  />
                ) : null}
              </>
            )}
          </View>
        </Animated.View>
      ) : null}
    </>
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
  noticeAction: { marginTop: 10, alignSelf: "flex-start" },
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
  targetBar: { flexDirection: "row", alignItems: "center", gap: 10, padding: 10, marginBottom: 12 },
  targetBubble: { width: 36, height: 36, borderRadius: 18, alignItems: "center", justifyContent: "center" },
  dimmed: { opacity: 0.5 },
  orRow: { flexDirection: "row", alignItems: "center", gap: 10, marginVertical: 12 },
  orLine: { flex: 1, height: StyleSheet.hairlineWidth },
  roundBtn: { alignItems: "center", justifyContent: "center" },
});
