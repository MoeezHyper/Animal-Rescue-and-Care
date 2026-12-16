// Cute SVG mascots for empty states, errors and loaders.
//   <Mascot name="cat" size={140} />            sleeping cat ("nothing here yet")
//   <Mascot name="dog" />                       happy dog ("all good / welcome")
//   <Mascot name="paw" />                       brand paw with heart
//   <Mascot name="bowl" />                      food bowl (nutrition)
//   <Mascot name="heart" />                     heart with paw (adoption, donations)
//   <Mascot name="oops" />                      dizzy dog with a plaster (errors)
// Idle animation: a gentle float that plays twice and then rests
// (no endless loops). Disabled when the OS "reduce motion" setting is on,
// or with `animated={false}`. Animations are cancelled on unmount.
//   <Mascot name="dog" wiggle={n} />   a quick happy wiggle each time `wiggle` changes
import React, { memo, useEffect } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import Svg, { Circle, Ellipse, G, Path, Rect } from 'react-native-svg';
import Animated, {
  Easing,
  cancelAnimation,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withDelay,
  withRepeat,
  withSequence,
  withTiming,
} from 'react-native-reanimated';
import { PawShape } from './Paw';
import { useLoopActive } from './motion';

const INK = '#3B2F2A';
const BLUSH = '#F9A8B8';

const SleepingCat = () => (
  <G>
    {/* tail */}
    <Path d="M96 86 C 116 74, 110 108, 72 106" stroke="#F2A86F" strokeWidth="10" strokeLinecap="round" fill="none" />
    {/* body */}
    <Ellipse cx="66" cy="84" rx="38" ry="22" fill="#F7B985" />
    <Path d="M70 66 q6 8 0 16 M82 67 q6 8 0 16 M94 72 q4 6 0 12" stroke="#E8955A" strokeWidth="3" strokeLinecap="round" fill="none" />
    {/* paws */}
    <Ellipse cx="50" cy="102" rx="9" ry="5" fill="#FDE3CC" />
    <Ellipse cx="70" cy="104" rx="9" ry="5" fill="#FDE3CC" />
    {/* ears */}
    <Path d="M20 62 L24 38 L40 52 Z" fill="#F7B985" />
    <Path d="M42 50 L56 36 L58 60 Z" fill="#F7B985" />
    <Path d="M24 56 L26 44 L34 52 Z" fill="#FBC9D4" />
    <Path d="M46 51 L53 43 L54 56 Z" fill="#FBC9D4" />
    {/* head */}
    <Circle cx="40" cy="70" r="21" fill="#F7B985" />
    <Ellipse cx="40" cy="78" rx="11" ry="8" fill="#FDE3CC" />
    {/* closed eyes */}
    <Path d="M28 68 q4.5 4 9 0" stroke={INK} strokeWidth="2.6" strokeLinecap="round" fill="none" />
    <Path d="M43 68 q4.5 4 9 0" stroke={INK} strokeWidth="2.6" strokeLinecap="round" fill="none" />
    <Circle cx="27" cy="76" r="3.4" fill={BLUSH} opacity="0.8" />
    <Circle cx="53" cy="76" r="3.4" fill={BLUSH} opacity="0.8" />
    {/* nose + mouth */}
    <Path d="M37.5 74 h5 l-2.5 3 z" fill="#E77A92" />
    <Path d="M40 77 q-2 3 -4.5 1.5 M40 77 q2 3 4.5 1.5" stroke={INK} strokeWidth="1.6" strokeLinecap="round" fill="none" />
  </G>
);

const DogFace = ({ mood = 'happy' }) => (
  <G>
    {/* body */}
    <Ellipse cx="60" cy="102" rx="27" ry="15" fill="#E9B872" />
    {/* ears */}
    <Ellipse cx="31" cy="54" rx="10" ry="20" fill="#B9783F" transform="rotate(22, 31, 54)" />
    <Ellipse cx="89" cy="54" rx="10" ry="20" fill="#B9783F" transform="rotate(-22, 89, 54)" />
    {/* head */}
    <Circle cx="60" cy="58" r="30" fill="#E9B872" />
    <Ellipse cx="72" cy="46" rx="9" ry="8" fill="#F4D3A1" />
    {/* snout */}
    <Ellipse cx="60" cy="70" rx="15" ry="11" fill="#FFF3E0" />
    <Ellipse cx="60" cy="64" rx="6" ry="4.5" fill={INK} />
    <Circle cx="58" cy="62.6" r="1.4" fill="#FFFFFF" opacity="0.7" />
    {mood === 'oops' ? (
      <G>
        {/* dizzy eyes */}
        <Path d="M44 48 l8 8 M52 48 l-8 8" stroke={INK} strokeWidth="3" strokeLinecap="round" />
        <Path d="M68 48 l8 8 M76 48 l-8 8" stroke={INK} strokeWidth="3" strokeLinecap="round" />
        {/* wobbly mouth */}
        <Path d="M52 76 q4 -3 8 0 q4 3 8 0" stroke={INK} strokeWidth="2.4" strokeLinecap="round" fill="none" />
        {/* plaster */}
        <G transform="rotate(-28, 44, 34)">
          <Rect x="32" y="30" width="24" height="9" rx="4.5" fill="#FBD5B5" />
          <Rect x="40" y="30" width="8" height="9" fill="#F4B998" />
        </G>
      </G>
    ) : (
      <G>
        <Circle cx="48" cy="52" r="4.4" fill={INK} />
        <Circle cx="72" cy="52" r="4.4" fill={INK} />
        <Circle cx="49.4" cy="50.6" r="1.4" fill="#FFFFFF" />
        <Circle cx="73.4" cy="50.6" r="1.4" fill="#FFFFFF" />
        <Path d="M53 72 q7 7 14 0" stroke={INK} strokeWidth="2.4" strokeLinecap="round" fill="none" />
        <Path d="M57 75 q3 10 6 0 z" fill="#F47C8F" />
      </G>
    )}
    <Circle cx="40" cy="66" r="4" fill={BLUSH} opacity="0.75" />
    <Circle cx="80" cy="66" r="4" fill={BLUSH} opacity="0.75" />
    {/* collar + tag */}
    <Path d="M38 86 q22 10 44 0" stroke="#16A34A" strokeWidth="6" strokeLinecap="round" fill="none" />
    <Circle cx="60" cy="94" r="5" fill="#FBBF24" />
  </G>
);

const BrandPaw = () => (
  <G>
    <Circle cx="60" cy="62" r="46" fill="#DCFCE7" />
    <G transform="translate(22, 22) scale(3.2)">
      <PawShape color="#16A34A" heart heartColor="#FFFFFF" />
    </G>
    <Circle cx="104" cy="26" r="4" fill="#FBBF24" />
    <Circle cx="16" cy="96" r="3" fill="#F9A8B8" />
  </G>
);

const Bowl = () => (
  <G>
    {/* kibble */}
    <Circle cx="44" cy="58" r="7" fill="#C98545" />
    <Circle cx="58" cy="52" r="7.5" fill="#B56F33" />
    <Circle cx="72" cy="57" r="7" fill="#C98545" />
    <Circle cx="84" cy="62" r="6" fill="#B56F33" />
    <Circle cx="34" cy="64" r="6" fill="#B56F33" />
    {/* bowl */}
    <Path d="M18 64 H102 C 100 92, 82 104, 60 104 C 38 104, 20 92, 18 64 Z" fill="#60A5FA" />
    <Ellipse cx="60" cy="64" rx="42" ry="7" fill="#93C5FD" />
    <G transform="translate(50, 76) scale(0.85)">
      <PawShape color="#FFFFFF" />
    </G>
    {/* bone */}
    <G transform="rotate(-20, 96, 30)">
      <Rect x="84" y="27" width="24" height="7" rx="3.5" fill="#EBD3AE" />
      <Circle cx="84" cy="27.5" r="4.5" fill="#EBD3AE" />
      <Circle cx="84" cy="33.5" r="4.5" fill="#EBD3AE" />
      <Circle cx="108" cy="27.5" r="4.5" fill="#EBD3AE" />
      <Circle cx="108" cy="33.5" r="4.5" fill="#EBD3AE" />
    </G>
  </G>
);

const HeartPaw = () => (
  <G>
    <Path
      d="M60 104 C 18 78, 10 48, 30 32 C 44 21, 56 28, 60 38 C 64 28, 76 21, 90 32 C 110 48, 102 78, 60 104 Z"
      fill="#FB7185"
    />
    <Path d="M38 40 q-8 6 -8 16" stroke="#FFFFFF" strokeWidth="4" strokeLinecap="round" opacity="0.6" fill="none" />
    <G transform="translate(42, 44) scale(1.5)">
      <PawShape color="#FFFFFF" />
    </G>
    <Path d="M100 18 l2 6 6 2 -6 2 -2 6 -2 -6 -6 -2 6 -2 z" fill="#FBBF24" />
    <Path d="M16 86 l1.5 4 4 1.5 -4 1.5 -1.5 4 -1.5 -4 -4 -1.5 4 -1.5 z" fill="#86EFAC" />
  </G>
);

const ART = {
  cat: SleepingCat,
  dog: () => <DogFace mood="happy" />,
  oops: () => <DogFace mood="oops" />,
  paw: BrandPaw,
  bowl: Bowl,
  heart: HeartPaw,
};

export const MASCOT_NAMES = Object.keys(ART);

function Zzz({ size }) {
  const t = useSharedValue(0);
  // Drifts only while the screen is focused and Reduce Motion is off;
  // otherwise parked at 0 (invisible).
  const active = useLoopActive();
  useEffect(() => {
    if (!active) {
      cancelAnimation(t);
      t.value = 0;
      return undefined;
    }
    t.value = withRepeat(withTiming(1, { duration: 1800, easing: Easing.out(Easing.quad) }), 4, false);
    return () => cancelAnimation(t);
  }, [t, active]);
  const s = useAnimatedStyle(() => ({
    opacity: t.value < 0.15 ? t.value / 0.15 : 1 - (t.value - 0.15) / 0.85,
    transform: [{ translateY: -t.value * size * 0.12 }, { translateX: t.value * size * 0.06 }],
  }));
  return (
    <Animated.View pointerEvents="none" style={[styles.zzz, { left: size * 0.28, top: size * 0.08 }, s]}>
      <Text style={{ color: '#8B9AF0', fontSize: size * 0.11, fontWeight: '800' }}>z</Text>
      <Text style={{ color: '#8B9AF0', fontSize: size * 0.08, fontWeight: '800', marginLeft: size * 0.04, marginTop: -size * 0.06 }}>z</Text>
    </Animated.View>
  );
}

export const Mascot = memo(function Mascot({ name = 'paw', size = 140, animated = true, wiggle, style }) {
  const reduceMotion = useReducedMotion();
  const play = animated && !reduceMotion;
  const float = useSharedValue(0);
  const wig = useSharedValue(0);

  useEffect(() => {
    if (!wiggle || reduceMotion) return undefined;
    const e = { duration: 90, easing: Easing.inOut(Easing.quad) };
    wig.value = withSequence(
      withTiming(1, e),
      withTiming(-1, { ...e, duration: 140 }),
      withTiming(0.6, { ...e, duration: 120 }),
      withTiming(0, { ...e, duration: 110 }),
    );
    return () => cancelAnimation(wig);
  }, [wiggle, reduceMotion, wig]);

  useEffect(() => {
    if (!play) return;
    // 2 gentle bobs, then rest.
    float.value = withDelay(
      250,
      withRepeat(
        withSequence(
          withTiming(1, { duration: 1100, easing: Easing.inOut(Easing.sin) }),
          withTiming(0, { duration: 1100, easing: Easing.inOut(Easing.sin) }),
        ),
        2,
        false,
      ),
    );
    return () => cancelAnimation(float);
  }, [play, float]);

  const bob = useAnimatedStyle(() => ({
    transform: [
      { translateY: -float.value * size * 0.025 - Math.abs(wig.value) * size * 0.03 },
      { rotate: `${(name === 'oops' ? -6 : 0) + float.value * 1.5 + wig.value * 8}deg` },
    ],
  }));

  const Art = ART[name] || ART.paw;
  return (
    <View style={[{ width: size, height: size }, style]} accessible={false} importantForAccessibility="no-hide-descendants">
      <Animated.View style={bob}>
        <Svg width={size} height={size} viewBox="0 0 120 120">
          <Art />
        </Svg>
      </Animated.View>
      {name === 'cat' && play ? <Zzz size={size} /> : null}
    </View>
  );
});

const styles = StyleSheet.create({
  zzz: { position: 'absolute', flexDirection: 'row' },
});

export default Mascot;
