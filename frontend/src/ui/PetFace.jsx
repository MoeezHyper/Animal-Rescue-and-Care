// Cute cat and dog faces drawn to match the mascots, used instead of the
// 🐱 / 🐶 emojis (which look different on every phone).
//   <PetFace species="cat" size={24} />
//   <PetFace species="dog" size={40} />
//   <PetFace species="other" />   falls back to the brand paw
import React, { memo } from 'react';
import Svg, { Circle, Ellipse, Path } from 'react-native-svg';
import { PawIcon } from './Paw';

const INK = '#3B2F2A';

const CatFace = () => (
  <>
    <Path d="M7 20 Q5 6 10 4.5 Q14 5 20 11 Z" fill="#F7B985" />
    <Path d="M41 20 Q43 6 38 4.5 Q34 5 28 11 Z" fill="#F7B985" />
    <Path d="M9.5 16.5 Q8.5 9 11 8 Q13.5 8.5 17 12 Z" fill="#FBC9D4" />
    <Path d="M38.5 16.5 Q39.5 9 37 8 Q34.5 8.5 31 12 Z" fill="#FBC9D4" />
    <Ellipse cx="24" cy="27" rx="18.5" ry="16.5" fill="#F7B985" />
    <Path d="M20 11.5 v4 M24 10.5 v5 M28 11.5 v4" stroke="#E8955A" strokeWidth="2" strokeLinecap="round" />
    <Ellipse cx="24" cy="34" rx="8.5" ry="6.2" fill="#FDE3CC" />
    <Ellipse cx="16.5" cy="26" rx="2.6" ry="3.1" fill={INK} />
    <Ellipse cx="31.5" cy="26" rx="2.6" ry="3.1" fill={INK} />
    <Circle cx="17.4" cy="24.8" r="1" fill="#fff" />
    <Circle cx="32.4" cy="24.8" r="1" fill="#fff" />
    <Ellipse cx="11.5" cy="31.5" rx="3" ry="2" fill="#F9A8B8" opacity="0.85" />
    <Ellipse cx="36.5" cy="31.5" rx="3" ry="2" fill="#F9A8B8" opacity="0.85" />
    <Path d="M22.2 30.6 h3.6 l-1.8 2.2 z" fill="#E77A92" />
    <Path d="M24 32.8 q-1.4 2.2 -3.2 1.1 M24 32.8 q1.4 2.2 3.2 1.1" stroke={INK} strokeWidth="1.2" strokeLinecap="round" fill="none" />
    <Path d="M3 29 L10 30.2 M3.5 34 L10 33 M45 29 L38 30.2 M44.5 34 L38 33" stroke={INK} strokeOpacity="0.3" strokeWidth="0.9" strokeLinecap="round" />
  </>
);

const DogFace = () => (
  <>
    <Ellipse cx="24" cy="26" rx="17" ry="16.5" fill="#E9B872" />
    <Path d="M28 10.5 C 36 9.5, 41 15, 39.5 24 C 37 23, 33 21, 30 17 Z" fill="#C98A4B" opacity="0.9" />
    <Path d="M10 11 C 3 12, 1.5 24, 5.5 31 C 8 32, 11 29, 12 24 C 13 18, 13 13, 10 11 Z" fill="#A8692F" />
    <Path d="M38 11 C 45 12, 46.5 24, 42.5 31 C 40 32, 37 29, 36 24 C 35 18, 35 13, 38 11 Z" fill="#A8692F" />
    <Ellipse cx="24" cy="33.5" rx="10" ry="7.5" fill="#FFF3E0" />
    <Ellipse cx="17" cy="24.5" rx="2.6" ry="3" fill={INK} />
    <Ellipse cx="31" cy="24.5" rx="2.6" ry="3" fill={INK} />
    <Circle cx="17.9" cy="23.4" r="1" fill="#fff" />
    <Circle cx="31.9" cy="23.4" r="1" fill="#fff" />
    <Ellipse cx="24" cy="30" rx="3.6" ry="2.6" fill={INK} />
    <Ellipse cx="23" cy="29.3" rx="1.1" ry="0.7" fill="#fff" opacity="0.7" />
    <Path d="M24 32.5 v2 M24 34.5 q-2.6 2.4 -5 0.6 M24 34.5 q2.6 2.4 5 0.6" stroke={INK} strokeWidth="1.2" strokeLinecap="round" fill="none" />
    <Path d="M21.6 35.8 q2.4 4.6 4.8 0 z" fill="#F47C8F" />
    <Ellipse cx="12" cy="30.5" rx="2.6" ry="1.7" fill="#F9A8B8" opacity="0.7" />
    <Ellipse cx="36" cy="30.5" rx="2.6" ry="1.7" fill="#F9A8B8" opacity="0.7" />
  </>
);

// Normalises 'Cat', 'cat', 'emotion_cat', 'Dog'... to 'cat' | 'dog' | null.
export function speciesKind(species) {
  const s = String(species || '').toLowerCase();
  if (s.includes('cat')) return 'cat';
  if (s.includes('dog')) return 'dog';
  return null;
}

export const PetFace = memo(function PetFace({ species, size = 24, color, style }) {
  const kind = speciesKind(species);
  if (!kind) return <PawIcon size={size * 0.85} color={color || '#16A34A'} style={style} />;
  return (
    <Svg width={size} height={size} viewBox="0 0 48 48" style={style} accessible={false}>
      {kind === 'cat' ? <CatFace /> : <DogFace />}
    </Svg>
  );
});

export default PetFace;
