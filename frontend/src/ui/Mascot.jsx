// Cute SVG mascots for empty states, errors and loaders.
//   <Mascot name="cat" size={140} />            sleeping cat ("nothing here yet"): breathes, blows a snot
//                                               bubble, snoozes "z z"; bump `wiggle` (a tap) and it pops
//                                               awake, turns grumpy, yawns and dozes off again
//   <Mascot name="dog" />                       happy dog ("all good / welcome")
//   <Mascot name="paw" />                       brand paw with heart
//   <Mascot name="bowl" />                      food bowl (nutrition)
//   <Mascot name="heart" />                     heart with paw (adoption, donations)
//   <Mascot name="oops" />                      dizzy dog with a plaster (errors)
// Idle animation: a gentle float that plays twice and then rests
// (the sleeping cat's "z z" keeps drifting while its screen is visible). Disabled when the OS "reduce motion" setting is on,
// or with `animated={false}`. Animations are cancelled on unmount.
//   <Mascot name="dog" wiggle={n} />   a quick happy wiggle each time `wiggle` changes
import React, { memo, useEffect } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import Svg, { Circle, Ellipse, G, Path, Rect } from 'react-native-svg';
import Animated, {
  Easing,
  cancelAnimation,
  useAnimatedStyle,
  useDerivedValue,
  useReducedMotion,
  useSharedValue,
  withDelay,
  withRepeat,
  withSequence,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { PawShape } from './Paw';
import { useLoopActive } from './motion';

const INK = '#3B2F2A';
const BLUSH = '#F9A8B8';

// The cat is drawn in parts (same 120×120 box) so AnimatedCat can blend its
// moods: asleep with a snot bubble, startled, grumpy, a big yawn, asleep again.
const CAT = { fur: '#F7B985', stripe: '#E8955A', tail: '#F2A86F', cream: '#FDE3CC', ear: '#FBC9D4' };

const CatShadow = () => <Ellipse cx="64" cy="108" rx="42" ry="4" fill="#000000" opacity="0.06" />;
const CatTailPuffed = () => (
  <G>
    <Path d="M96 86 C 114 76, 118 56, 106 44" stroke={CAT.tail} strokeWidth="15" strokeLinecap="round" fill="none" />
    <Circle cx="106" cy="44" r="7" fill={CAT.cream} />
  </G>
);
const CatBody = () => (
  <G>
    <Ellipse cx="68" cy="86" rx="38" ry="21" fill={CAT.fur} />
    <Path d="M74 67 q6 8 0 16 M86 69 q6 8 0 15 M97 75 q4 6 0 11" stroke={CAT.stripe} strokeWidth="3" strokeLinecap="round" fill="none" />
  </G>
);
const CatTailCurled = () => (
  <G>
    <Path d="M100 92 C 113 100, 104 109, 88 108 L 70 107" stroke={CAT.tail} strokeWidth="9" strokeLinecap="round" fill="none" />
    <Circle cx="68" cy="107" r="5" fill={CAT.cream} />
  </G>
);
const CatEarLeft = () => (
  <G>
    <Path d="M20 60 Q16 34 24 32 Q31 33 42 47 Z" fill={CAT.fur} />
    <Path d="M24 54 Q22 40 26 38 Q31 40 36 47 Z" fill={CAT.ear} />
  </G>
);
const CatEarRight = () => (
  <G>
    <Path d="M40 46 Q51 31 58 32 Q65 35 61 60 Z" fill={CAT.fur} />
    <Path d="M45 46 Q53 38 56 38 Q60 41 58 53 Z" fill={CAT.ear} />
  </G>
);
const CatHead = () => (
  <G>
    <Circle cx="40" cy="68" r="23" fill={CAT.fur} />
    <Path d="M35 48 v5 M40 47 v6 M45 48 v5" stroke={CAT.stripe} strokeWidth="2.4" strokeLinecap="round" />
    <Ellipse cx="40" cy="78" rx="11.5" ry="8" fill={CAT.cream} />
    <Path
      d="M13 73 L24 75.5 M13 79.5 L24 78.5 M56 75.5 L67 73 M56 78.5 L67 79.5"
      stroke={INK}
      strokeOpacity="0.35"
      strokeWidth="1.2"
      strokeLinecap="round"
    />
    <Ellipse cx="25.5" cy="75" rx="4.2" ry="2.8" fill={BLUSH} opacity="0.85" />
    <Ellipse cx="54.5" cy="75" rx="4.2" ry="2.8" fill={BLUSH} opacity="0.85" />
    <Path d="M37.3 73 h5.4 l-2.7 3.1 z" fill="#E77A92" />
  </G>
);
const CatFaceAsleep = () => (
  <G>
    <Path d="M28 66 q4.5 4.5 9 0 M43 66 q4.5 4.5 9 0" stroke={INK} strokeWidth="2.6" strokeLinecap="round" fill="none" />
    <Path d="M40 76 q-2 3 -4.5 1.5 M40 76 q2 3 4.5 1.5" stroke={INK} strokeWidth="1.6" strokeLinecap="round" fill="none" />
  </G>
);
const CatFaceStartled = () => (
  <G>
    <Circle cx="32.5" cy="65" r="5" fill={INK} />
    <Circle cx="47.5" cy="65" r="5" fill={INK} />
    <Circle cx="34.3" cy="63.2" r="1.8" fill="#FFFFFF" />
    <Circle cx="49.3" cy="63.2" r="1.8" fill="#FFFFFF" />
    <Ellipse cx="40" cy="80" rx="2.4" ry="2.8" fill="#6B3B2E" />
  </G>
);
const CatFaceGrumpy = () => (
  <G>
    <Path d="M27.5 63 L37.5 65.5 L37.5 66.5 A5 5 0 0 1 27.5 66.5 Z" fill={INK} />
    <Path d="M52.5 63 L42.5 65.5 L42.5 66.5 A5 5 0 0 0 52.5 66.5 Z" fill={INK} />
    <Circle cx="34.5" cy="67.2" r="1.2" fill="#FFFFFF" />
    <Circle cx="45.5" cy="67.2" r="1.2" fill="#FFFFFF" />
    <Path d="M35.5 81 q4.5 -3.5 9 0" stroke={INK} strokeWidth="1.8" strokeLinecap="round" fill="none" />
  </G>
);
const CatFaceYawn = () => (
  <G>
    <Path
      d="M28 65 l4.5 2.5 l-4.5 2.5 M52 65 l-4.5 2.5 l4.5 2.5"
      stroke={INK}
      strokeWidth="2.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      fill="none"
    />
    <Ellipse cx="40" cy="80.5" rx="4.6" ry="5.2" fill="#6B3B2E" />
    <Ellipse cx="40" cy="83.3" rx="3" ry="1.9" fill="#F47C8F" />
  </G>
);
const CatPaws = () => (
  <G>
    <Ellipse cx="29" cy="92" rx="7.5" ry="4.6" fill={CAT.cream} />
    <Ellipse cx="49" cy="93" rx="7.5" ry="4.6" fill={CAT.cream} />
    <Path d="M27 90.5 v2.2 M31 90.5 v2.2 M47 91.5 v2.2 M51 91.5 v2.2" stroke={CAT.stripe} strokeWidth="1.1" strokeLinecap="round" opacity="0.6" />
  </G>
);
const AngerMark = () => (
  <Path
    d="M64 34 q3 3.5 0 7 M72 34 q-3 3.5 0 7 M62.5 35.5 q3.5 3 7 0 M62.5 43.5 q3.5 -3 7 0"
    stroke="#EF4444"
    strokeWidth="2.4"
    strokeLinecap="round"
    fill="none"
  />
);
const SnotBubble = () => (
  <G>
    <Circle cx="49" cy="76" r="5.5" fill="#BFE3FF" fillOpacity="0.55" stroke="#8EC9F5" strokeWidth="0.9" />
    <Circle cx="47.3" cy="74.3" r="1.4" fill="#FFFFFF" />
  </G>
);

// Still picture of the sleeping cat (used when it is not animated).
const SleepingCat = () => (
  <G>
    <CatShadow />
    <CatBody />
    <CatTailCurled />
    <CatEarLeft />
    <CatEarRight />
    <CatHead />
    <CatFaceAsleep />
    <CatPaws />
  </G>
);

// The dog is drawn in parts (all in the same 120×120 box) so AnimatedDog can
// move the tail, ears and eyes on their own. Doggy cues: long floppy ears, a
// patch around one eye, a big muzzle, an open mouth with a tongue and a bone
// tag (a round tag read as a cat's bell).
const DOG = {
  fur: '#E9B872',
  ear: '#A8692F',
  patch: '#C98A4B',
  muzzle: '#FFF3E0',
  mouth: '#6B3B2E',
  tongue: '#F47C8F',
  tag: '#FBBF24',
};

const DogTail = () => (
  <Path d="M80 106 C 92 107, 100 102, 102 92" stroke={DOG.fur} strokeWidth="7" strokeLinecap="round" fill="none" />
);

const DogBody = () => (
  <G>
    <Ellipse cx="60" cy="104" rx="26" ry="14" fill={DOG.fur} />
    <Ellipse cx="49" cy="114" rx="7" ry="4" fill={DOG.muzzle} />
    <Ellipse cx="71" cy="114" rx="7" ry="4" fill={DOG.muzzle} />
  </G>
);

const BoneTag = ({ x, y }) => (
  <G>
    <Rect x={x - 6} y={y - 1.8} width="12" height="3.6" rx="1.8" fill={DOG.tag} />
    <Circle cx={x - 6} cy={y - 1.8} r="2.3" fill={DOG.tag} />
    <Circle cx={x - 6} cy={y + 1.8} r="2.3" fill={DOG.tag} />
    <Circle cx={x + 6} cy={y - 1.8} r="2.3" fill={DOG.tag} />
    <Circle cx={x + 6} cy={y + 1.8} r="2.3" fill={DOG.tag} />
  </G>
);

// Head without ears and eyes.
const DogHead = ({ mood = 'happy' }) => (
  <G>
    <Ellipse cx="60" cy="57" rx="30" ry="27" fill={DOG.fur} />
    {/* patch around the right eye */}
    <Ellipse cx="73" cy="51" rx="9.5" ry="9" fill={DOG.patch} />
    <Circle cx="42" cy="64" r="3.8" fill={BLUSH} opacity="0.7" />
    <Circle cx="78" cy="64" r="3.8" fill={BLUSH} opacity="0.7" />
    {/* muzzle */}
    <Ellipse cx="60" cy="71" rx="17" ry="12" fill={DOG.muzzle} />
    {mood === 'oops' ? (
      <G>
        {/* wobbly mouth */}
        <Path d="M52 77 q4 -3 8 0 q4 3 8 0" stroke={INK} strokeWidth="2.4" strokeLinecap="round" fill="none" />
        {/* plaster */}
        <G transform="rotate(-18, 55, 34)">
          <Rect x="44" y="30" width="22" height="8" rx="4" fill="#FBD5B5" />
          <Rect x="51" y="30" width="8" height="8" fill="#F4B998" />
        </G>
      </G>
    ) : (
      <G>
        {/* open happy mouth with tongue */}
        <Path d="M60 68.5 V72" stroke={INK} strokeWidth="1.8" strokeLinecap="round" />
        <Path d="M51.5 72.5 Q60 70 68.5 72.5 Q66.5 82 60 82 Q53.5 82 51.5 72.5 Z" fill={DOG.mouth} />
        <Path d="M55 78 Q60 74.8 65 78 Q64.5 84.5 60 84.5 Q55.5 84.5 55 78 Z" fill={DOG.tongue} />
      </G>
    )}
    {/* nose */}
    <Ellipse cx="60" cy="64.5" rx="6.6" ry="4.8" fill={INK} />
    <Circle cx="57.8" cy="62.9" r="1.5" fill="#FFFFFF" opacity="0.7" />
    {/* collar + bone tag */}
    <Path d="M38 85 q22 10 44 0" stroke="#16A34A" strokeWidth="6" strokeLinecap="round" fill="none" />
    <BoneTag x={60} y={94} />
  </G>
);

// Long floppy ears hanging from the top of the head.
const EAR_LEFT = 'M41 33 C 27 29, 17 45, 19 63 C 20 72, 30 75, 34 67 C 38 59, 43 46, 41 33 Z';
const EAR_RIGHT = 'M79 33 C 93 29, 103 45, 101 63 C 100 72, 90 75, 86 67 C 82 59, 77 46, 79 33 Z';
const DogEarLeft = () => <Path d={EAR_LEFT} fill={DOG.ear} />;
const DogEarRight = () => <Path d={EAR_RIGHT} fill={DOG.ear} />;

const DogEyes = ({ mood = 'happy' }) =>
  mood === 'oops' ? (
    <G>
      {/* dizzy eyes */}
      <Path d="M44 48 l8 8 M52 48 l-8 8" stroke={INK} strokeWidth="3" strokeLinecap="round" />
      <Path d="M68 48 l8 8 M76 48 l-8 8" stroke={INK} strokeWidth="3" strokeLinecap="round" />
    </G>
  ) : (
    <G>
      <Circle cx="48" cy="52" r="4.6" fill={INK} />
      <Circle cx="72" cy="52" r="4.6" fill={INK} />
      <Circle cx="49.5" cy="50.5" r="1.5" fill="#FFFFFF" />
      <Circle cx="73.5" cy="50.5" r="1.5" fill="#FFFFFF" />
    </G>
  );

const DogFace = ({ mood = 'happy' }) => (
  <G>
    <DogTail />
    <DogBody />
    <DogHead mood={mood} />
    <DogEarLeft />
    <DogEarRight />
    <DogEyes mood={mood} />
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

// The heart is drawn in parts too, so AnimatedHeart can beat it, twinkle the
// sparkles and send little hearts floating up.
const HeartBody = () => (
  <G>
    <Path
      d="M60 104 C 18 78, 10 48, 30 32 C 44 21, 56 28, 60 38 C 64 28, 76 21, 90 32 C 110 48, 102 78, 60 104 Z"
      fill="#FB7185"
    />
    <Path d="M38 40 q-8 6 -8 16" stroke="#FFFFFF" strokeWidth="4" strokeLinecap="round" opacity="0.6" fill="none" />
    <G transform="translate(42, 44) scale(1.5)">
      <PawShape color="#FFFFFF" />
    </G>
  </G>
);
// Sparkle centres in the 120 box: gold top-right, mint bottom-left, pink top-left.
const SPARKLES = [
  { x: 100, y: 26, r: 8, fill: '#FBBF24' },
  { x: 16, y: 91.5, r: 5.5, fill: '#86EFAC' },
  { x: 20, y: 22, r: 4.5, fill: '#F9A8D4' },
];
const Sparkle = ({ x, y, r, fill }) => (
  <Path
    d={`M${x} ${y - r} Q${x + r * 0.18} ${y - r * 0.18} ${x + r} ${y} Q${x + r * 0.18} ${y + r * 0.18} ${x} ${y + r} Q${x - r * 0.18} ${y + r * 0.18} ${x - r} ${y} Q${x - r * 0.18} ${y - r * 0.18} ${x} ${y - r} Z`}
    fill={fill}
  />
);
// Little hearts that float up from behind the big one.
const MINI_HEARTS = [
  { x: 86, y: 34, s: 1.7, fill: '#FDA4AF' },
  { x: 34, y: 30, s: 1.3, fill: '#FECDD3' },
];
const MiniHeart = ({ x, y, s, fill }) => (
  <G transform={`translate(${x}, ${y}) scale(${s})`}>
    <Path d="M0 3.2 C -5.5 -0.8, -3.4 -5.6, 0 -2.6 C 3.4 -5.6, 5.5 -0.8, 0 3.2 Z" fill={fill} />
  </G>
);
const HeartPaw = () => (
  <G>
    <HeartBody />
    <Sparkle {...SPARKLES[0]} />
    <Sparkle {...SPARKLES[1]} />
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

function Zzz({ size, gate }) {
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
    // Keeps snoozing while the screen is visible (stops off-screen / Reduce Motion).
    t.value = withRepeat(withTiming(1, { duration: 1800, easing: Easing.out(Easing.quad) }), -1, false);
    return () => cancelAnimation(t);
  }, [t, active]);
  const s = useAnimatedStyle(() => ({
    opacity: (t.value < 0.15 ? t.value / 0.15 : 1 - (t.value - 0.15) / 0.85) * (gate ? gate.value : 1),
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
    if (name === 'cat') {
      // An irritated shake once the startled cat turns grumpy (see AnimatedCat).
      const e = { duration: 55, easing: Easing.inOut(Easing.quad) };
      wig.value = withDelay(CAT_GRUMPY_AT, withSequence(
        withTiming(0.8, e),
        withTiming(-0.8, e),
        withTiming(0.7, e),
        withTiming(-0.7, e),
        withTiming(0.4, e),
        withTiming(0, { ...e, duration: 90 }),
      ));
      return () => cancelAnimation(wig);
    }
    const e = { duration: 90, easing: Easing.inOut(Easing.quad) };
    wig.value = withSequence(
      withTiming(1, e),
      withTiming(-1, { ...e, duration: 140 }),
      withTiming(0.6, { ...e, duration: 120 }),
      withTiming(0, { ...e, duration: 110 }),
    );
    return () => cancelAnimation(wig);
  }, [wiggle, reduceMotion, wig, name]);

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
        {name === 'cat' ? (
          <AnimatedCat size={size} play={play} poke={wiggle} />
        ) : name === 'heart' ? (
          <AnimatedHeart size={size} play={play} poke={wiggle} />
        ) : (
          <Svg width={size} height={size} viewBox="0 0 120 120">
            <Art />
          </Svg>
        )}
      </Animated.View>
    </View>
  );
});

// A living version of the happy dog for hero spots (welcome screen): it
// breathes, wags its tail, blinks and its ears sway; bump `hop` (e.g. on tap)
// for a happy jump with flapping ears. Loops run only while the screen is
// focused and Reduce Motion is off; otherwise the dog sits still.
//   <AnimatedDog size={122} hop={taps} />
const LAYER = StyleSheet.absoluteFill;

// Rotate a full-size layer about point (x, y) of the 120 box: move the pivot
// to the centre, rotate, move back (no transformOrigin needed).
function pivot(x, y, size, deg) {
  'worklet';
  const dx = ((x - 60) / 120) * size;
  const dy = ((y - 60) / 120) * size;
  return [{ translateX: dx }, { translateY: dy }, { rotate: `${deg}deg` }, { translateX: -dx }, { translateY: -dy }];
}

// Ear hinges and the tail base, in the 120 box.
const HINGE = { tail: [80, 106], earL: [41, 33], earR: [79, 33], eyes: [60, 52] };

function DogLayer({ size, style, children }) {
  return (
    <Animated.View pointerEvents="none" style={[LAYER, style]}>
      <Svg width={size} height={size} viewBox="0 0 120 120">
        {children}
      </Svg>
    </Animated.View>
  );
}

export const AnimatedDog = memo(function AnimatedDog({ size = 120, hop, style }) {
  const active = useLoopActive();
  const breathe = useSharedValue(0);
  const tail = useSharedValue(0);
  const blink = useSharedValue(0);
  const jump = useSharedValue(0);

  useEffect(() => {
    if (!active) {
      [breathe, tail, blink].forEach((v) => {
        cancelAnimation(v);
        v.value = 0;
      });
      return undefined;
    }
    const sin = Easing.inOut(Easing.sin);
    breathe.value = withRepeat(
      withSequence(withTiming(1, { duration: 1400, easing: sin }), withTiming(0, { duration: 1400, easing: sin })),
      -1,
      false,
    );
    // Wag in bursts: four quick swishes, then a short rest.
    const swish = { duration: 150, easing: sin };
    tail.value = withRepeat(
      withSequence(
        withTiming(1, swish),
        withTiming(-1, swish),
        withTiming(1, swish),
        withTiming(-1, swish),
        withTiming(0, swish),
        withTiming(0, { duration: 1300 }),
      ),
      -1,
      false,
    );
    blink.value = withRepeat(
      withSequence(
        withDelay(2600, withTiming(1, { duration: 70 })),
        withTiming(0, { duration: 110 }),
      ),
      -1,
      false,
    );
    return () => [breathe, tail, blink].forEach(cancelAnimation);
  }, [active, breathe, tail, blink]);

  useEffect(() => {
    if (!hop || !active) return undefined;
    jump.value = withSequence(
      withTiming(1, { duration: 150, easing: Easing.out(Easing.quad) }),
      withTiming(0, { duration: 420, easing: Easing.bounce }),
    );
    return () => cancelAnimation(jump);
  }, [hop, active, jump]);

  const bodyStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: -breathe.value * size * 0.02 - jump.value * size * 0.1 }],
  }));
  const tailStyle = useAnimatedStyle(() => ({
    transform: pivot(HINGE.tail[0], HINGE.tail[1], size, tail.value * (16 + jump.value * 10)),
  }));
  // Ears lag behind the head: they swing out as it rises.
  const earL = useAnimatedStyle(() => ({
    transform: pivot(HINGE.earL[0], HINGE.earL[1], size, breathe.value * 5 + jump.value * 22),
  }));
  const earR = useAnimatedStyle(() => ({
    transform: pivot(HINGE.earR[0], HINGE.earR[1], size, -(breathe.value * 5 + jump.value * 22)),
  }));
  const eyes = useAnimatedStyle(() => {
    const dy = ((HINGE.eyes[1] - 60) / 120) * size;
    return { transform: [{ translateY: dy }, { scaleY: 1 - blink.value * 0.88 }, { translateY: -dy }] };
  });

  return (
    <View
      style={[{ width: size, height: size }, style]}
      accessible={false}
      importantForAccessibility="no-hide-descendants"
    >
      <Animated.View style={[LAYER, bodyStyle]}>
        <DogLayer size={size} style={tailStyle}>
          <DogTail />
        </DogLayer>
        <DogLayer size={size}>
          <DogBody />
          <DogHead />
        </DogLayer>
        <DogLayer size={size} style={earL}>
          <DogEarLeft />
        </DogLayer>
        <DogLayer size={size} style={earR}>
          <DogEarRight />
        </DogLayer>
        <DogLayer size={size} style={eyes}>
          <DogEyes />
        </DogLayer>
      </Animated.View>
    </View>
  );
});


// The sleeping cat. `poke` changes (a tap) wake it up: the bubble pops, it
// jumps, startled, turns grumpy (ears back, puffed tail, anger mark), yawns
// and dozes off again. One shared value `mood` walks through the stages
// 0 asleep, 1 startled, 2 grumpy, 3 yawn, 4 asleep again; every layer blends
// by its distance to a stage, so all moves are smooth both ways.
export const CAT_GRUMPY_AT = 380; // ms after a poke when the cat turns grumpy

function stageWeight(mood, stage) {
  'worklet';
  return Math.max(0, 1 - Math.abs(mood - stage));
}

// Scale a full-size layer about point (x, y) of the 120 box.
function scaleAbout(x, y, size, sx, sy) {
  'worklet';
  const dx = ((x - 60) / 120) * size;
  const dy = ((y - 60) / 120) * size;
  return [{ translateX: dx }, { translateY: dy }, { scaleX: sx }, { scaleY: sy }, { translateX: -dx }, { translateY: -dy }];
}

const AnimatedCat = memo(function AnimatedCat({ size, play, poke }) {
  const loops = useLoopActive();
  const active = play && loops;
  const breath = useSharedValue(0);
  const mood = useSharedValue(0);

  useEffect(() => {
    if (!active) {
      cancelAnimation(breath);
      breath.value = 0;
      return undefined;
    }
    const sin = Easing.inOut(Easing.sin);
    breath.value = withRepeat(
      withSequence(withTiming(1, { duration: 1600, easing: sin }), withTiming(0, { duration: 1600, easing: sin })),
      -1,
      false,
    );
    return () => cancelAnimation(breath);
  }, [active, breath]);

  useEffect(() => {
    if (!poke) return undefined;
    if (!play) {
      // Reduce Motion: just show the grumpy face for a moment.
      mood.value = withSequence(withTiming(2, { duration: 0 }), withDelay(1800, withTiming(0, { duration: 0 })));
      return () => cancelAnimation(mood);
    }
    // Poked while yawning or dozing off: start again from asleep, not
    // backwards through the grumpy face.
    if (mood.value > 2.5) mood.value = 0;
    const out = Easing.out(Easing.quad);
    const inOut = Easing.inOut(Easing.quad);
    mood.value = withSequence(
      withTiming(1, { duration: 150, easing: out }),
      withDelay(CAT_GRUMPY_AT - 150 - 30, withTiming(2, { duration: 180, easing: inOut })),
      withDelay(1300, withTiming(3, { duration: 320, easing: inOut })),
      withDelay(650, withTiming(4, { duration: 700, easing: inOut })),
      withTiming(0, { duration: 0 }),
    );
    return () => cancelAnimation(mood);
  }, [poke, play, mood]);

  // z z fades in only once the cat is fully asleep again.
  const zzz = useDerivedValue(() => {
    const asleep = stageWeight(mood.value, 0) + stageWeight(mood.value, 4);
    return Math.max(0, asleep * 2 - 1);
  });

  const hop = useAnimatedStyle(() => {
    const m = mood.value;
    return { transform: [{ translateY: m < 1 ? -Math.sin(Math.PI * m) * size * 0.07 : 0 }] };
  });
  const asleepOf = (m) => {
    'worklet';
    return stageWeight(m, 0) + stageWeight(m, 4);
  };
  const puffOf = (m) => {
    'worklet';
    return Math.min(1, Math.max(0, Math.min(m / 0.7, (3.4 - m) / 0.8)));
  };
  const body = useAnimatedStyle(() => ({
    transform: scaleAbout(68, 106, size, 1, 1 + 0.035 * breath.value * asleepOf(mood.value)),
  }));
  const head = useAnimatedStyle(() => ({
    transform: [{ translateY: -breath.value * asleepOf(mood.value) * size * 0.014 }],
  }));
  const tailPuffed = useAnimatedStyle(() => {
    const p = puffOf(mood.value);
    return { opacity: p, transform: pivot(96, 86, size, (1 - p) * 40) };
  });
  const tailCurled = useAnimatedStyle(() => ({ opacity: 1 - puffOf(mood.value) }));
  const earAngle = (m) => {
    'worklet';
    return 6 * stageWeight(m, 1) - 30 * stageWeight(m, 2) - 10 * stageWeight(m, 3);
  };
  const earL = useAnimatedStyle(() => ({ transform: pivot(31, 52, size, earAngle(mood.value)) }));
  const earR = useAnimatedStyle(() => ({ transform: pivot(51, 50, size, -earAngle(mood.value)) }));
  const asleepFace = useAnimatedStyle(() => ({ opacity: asleepOf(mood.value) }));
  const startledFace = useAnimatedStyle(() => ({ opacity: stageWeight(mood.value, 1) }));
  const grumpyFace = useAnimatedStyle(() => ({ opacity: stageWeight(mood.value, 2) }));
  const yawnFace = useAnimatedStyle(() => {
    const w = stageWeight(mood.value, 3);
    return { opacity: w, transform: scaleAbout(40, 80, size, 1, 0.7 + 0.3 * w) };
  });
  const anger = useAnimatedStyle(() => {
    const w = stageWeight(mood.value, 2);
    return { opacity: w, transform: scaleAbout(67, 39, size, 0.4 + 0.6 * w, 0.4 + 0.6 * w) };
  });
  // The bubble grows and shrinks with each breath and pops when poked.
  const bubble = useAnimatedStyle(() => {
    const m = mood.value;
    const popping = m < 1 ? m : 0;
    const s = (0.45 + 0.55 * breath.value) * (1 + popping * 1.4);
    const o = m < 1 ? Math.max(0, 1 - m * 3) : stageWeight(m, 4) * stageWeight(m, 4);
    return { opacity: o, transform: scaleAbout(46, 76, size, s, s) };
  });

  return (
    <View style={{ width: size, height: size }}>
      <DogLayer size={size}>
        <CatShadow />
      </DogLayer>
      <Animated.View style={[LAYER, hop]}>
        <DogLayer size={size} style={tailPuffed}>
          <CatTailPuffed />
        </DogLayer>
        <DogLayer size={size} style={body}>
          <CatBody />
        </DogLayer>
        <DogLayer size={size} style={tailCurled}>
          <CatTailCurled />
        </DogLayer>
        <Animated.View style={[LAYER, head]}>
          <DogLayer size={size} style={earL}>
            <CatEarLeft />
          </DogLayer>
          <DogLayer size={size} style={earR}>
            <CatEarRight />
          </DogLayer>
          <DogLayer size={size}>
            <CatHead />
          </DogLayer>
          <DogLayer size={size} style={asleepFace}>
            <CatFaceAsleep />
          </DogLayer>
          <DogLayer size={size} style={startledFace}>
            <CatFaceStartled />
          </DogLayer>
          <DogLayer size={size} style={grumpyFace}>
            <CatFaceGrumpy />
          </DogLayer>
          <DogLayer size={size} style={yawnFace}>
            <CatFaceYawn />
          </DogLayer>
          <DogLayer size={size} style={bubble}>
            <SnotBubble />
          </DogLayer>
          <DogLayer size={size} style={anger}>
            <AngerMark />
          </DogLayer>
        </Animated.View>
        <DogLayer size={size}>
          <CatPaws />
        </DogLayer>
      </Animated.View>
      {active ? <Zzz size={size} gate={zzz} /> : null}
    </View>
  );
});

// The heart mascot: a "lub-dub" heartbeat with a short rest, sparkles that
// twinkle in turn and little hearts floating up. A tap (`poke`) gives one
// big happy beat. Loops only while the screen is focused and Reduce Motion is
// off; otherwise it is the still picture.
const AnimatedHeart = memo(function AnimatedHeart({ size, play, poke }) {
  const loops = useLoopActive();
  const active = play && loops;
  const beat = useSharedValue(0);
  const pump = useSharedValue(0);
  const twinkle = useSharedValue(0);
  const rise = useSharedValue(0);
  const on = useSharedValue(0); // mirrors `active` for the worklets

  useEffect(() => {
    on.value = active ? 1 : 0;
    if (!active) {
      [beat, twinkle, rise].forEach((v) => {
        cancelAnimation(v);
        v.value = 0;
      });
      return undefined;
    }
    const out = Easing.out(Easing.quad);
    const inn = Easing.in(Easing.quad);
    beat.value = withRepeat(
      withSequence(
        withTiming(1, { duration: 130, easing: out }),
        withTiming(0, { duration: 150, easing: inn }),
        withTiming(0.65, { duration: 120, easing: out }),
        withTiming(0, { duration: 260, easing: inn }),
        withTiming(0, { duration: 900 }),
      ),
      -1,
      false,
    );
    twinkle.value = withRepeat(withTiming(1, { duration: 2400, easing: Easing.linear }), -1, false);
    rise.value = withRepeat(withTiming(1, { duration: 3200, easing: Easing.linear }), -1, false);
    return () => [beat, twinkle, rise].forEach(cancelAnimation);
  }, [active, beat, twinkle, rise, on]);

  useEffect(() => {
    if (!poke || !play) return undefined;
    pump.value = withSequence(
      withTiming(1, { duration: 140, easing: Easing.out(Easing.back(2)) }),
      withSpring(0, { damping: 6, stiffness: 160 }),
    );
    return () => cancelAnimation(pump);
  }, [poke, play, pump]);

  const body = useAnimatedStyle(() => {
    const s = 1 + beat.value * 0.075 + pump.value * 0.16;
    // Squash a touch on the way up so the beat feels springy.
    return { transform: scaleAbout(60, 66, size, s * (1 + beat.value * 0.015), s) };
  });
  // Each sparkle twinkles in its own slot of the 2.4 s cycle.
  const sparkleStyle = (i) => {
    'worklet';
    const phase = (twinkle.value + i / SPARKLES.length) % 1;
    const w = phase < 0.4 ? Math.sin((phase / 0.4) * Math.PI) : 0;
    const k = on.value ? 0.55 + 0.45 * (1 - w) + w * 0.6 : 1;
    const sp = SPARKLES[i];
    const base = i === 2 ? (on.value ? w : 0) : 1; // the pink one only shows while twinkling
    return {
      opacity: base,
      transform: [...scaleAbout(sp.x, sp.y, size, k + pump.value * 0.4, k + pump.value * 0.4), ...pivot(sp.x, sp.y, size, w * 45)],
    };
  };
  const sp0 = useAnimatedStyle(() => sparkleStyle(0));
  const sp1 = useAnimatedStyle(() => sparkleStyle(1));
  const sp2 = useAnimatedStyle(() => sparkleStyle(2));
  const miniStyle = (i) => {
    'worklet';
    const t = (rise.value + i * 0.5) % 1;
    const fade = t < 0.2 ? t / 0.2 : t > 0.7 ? Math.max(0, (1 - t) / 0.3) : 1;
    return {
      opacity: on.value ? fade * 0.95 : 0,
      transform: [
        { translateX: Math.sin(t * Math.PI * 2) * size * 0.025 },
        { translateY: -t * size * 0.2 },
        ...scaleAbout(MINI_HEARTS[i].x, MINI_HEARTS[i].y, size, 0.6 + t * 0.5, 0.6 + t * 0.5),
      ],
    };
  };
  const mini0 = useAnimatedStyle(() => miniStyle(0));
  const mini1 = useAnimatedStyle(() => miniStyle(1));

  return (
    <View style={{ width: size, height: size }}>
      <DogLayer size={size} style={mini0}>
        <MiniHeart {...MINI_HEARTS[0]} />
      </DogLayer>
      <DogLayer size={size} style={mini1}>
        <MiniHeart {...MINI_HEARTS[1]} />
      </DogLayer>
      <DogLayer size={size} style={body}>
        <HeartBody />
      </DogLayer>
      <DogLayer size={size} style={sp0}>
        <Sparkle {...SPARKLES[0]} />
      </DogLayer>
      <DogLayer size={size} style={sp1}>
        <Sparkle {...SPARKLES[1]} />
      </DogLayer>
      <DogLayer size={size} style={sp2}>
        <Sparkle {...SPARKLES[2]} />
      </DogLayer>
    </View>
  );
});

const styles = StyleSheet.create({
  zzz: { position: 'absolute', flexDirection: 'row' },
});

export default Mascot;
