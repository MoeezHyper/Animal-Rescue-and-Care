// Paw-print motif: a single SVG paw and a faint decorative background pattern.
import React, { memo } from 'react';
import { StyleSheet, View } from 'react-native';
import Svg, { Ellipse, G, Path } from 'react-native-svg';

// The paw shape in a 24×24 box, reused by the pattern and loaders.
export const PawShape = ({ color, heart = false, heartColor = '#FFFFFF' }) => (
  <G>
    <Ellipse cx="12" cy="16" rx="5.4" ry="4.6" fill={color} />
    <Ellipse cx="5.6" cy="10.4" rx="2" ry="2.5" fill={color} transform="rotate(-24, 5.6, 10.4)" />
    <Ellipse cx="9.4" cy="6.4" rx="2.1" ry="2.7" fill={color} transform="rotate(-8, 9.4, 6.4)" />
    <Ellipse cx="14.6" cy="6.4" rx="2.1" ry="2.7" fill={color} transform="rotate(8, 14.6, 6.4)" />
    <Ellipse cx="18.4" cy="10.4" rx="2" ry="2.5" fill={color} transform="rotate(24, 18.4, 10.4)" />
    {heart ? (
      <Path
        d="M12 19.3C6.9 16 8.6 12.2 12 14.5C15.4 12.2 17.1 16 12 19.3Z"
        fill={heartColor}
      />
    ) : null}
  </G>
);

// <PawIcon size={18} color={theme.primary} />   <PawIcon heart />
export const PawIcon = memo(function PawIcon({ size = 20, color = '#16A34A', heart = false, heartColor, style }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" style={style}>
      <PawShape color={color} heart={heart} heartColor={heartColor} />
    </Svg>
  );
});

// Hand-placed (not tiled) so it looks scattered and stays cheap: 9 paws.
// [x%, y%, size, rotation]
// No spot near the middle: centred loaders and empty states sit there, and a
// background paw next to them reads as part of the loader.
const SPOTS = [
  [6, 4, 34, -18],
  [78, 9, 26, 22],
  [44, 20, 20, -6],
  [88, 33, 30, -28],
  [10, 41, 24, 16],
  [22, 68, 28, -22],
  [84, 74, 22, 30],
  [46, 88, 26, -10],
];

// Faint scattered paw prints behind content. Absolutely fills its parent and
// ignores touches. `opacity` 0.04–0.08 is the sweet spot.
export const PawPattern = memo(function PawPattern({ color = '#16A34A', opacity = 0.05, style }) {
  return (
    <View pointerEvents="none" style={[StyleSheet.absoluteFill, { opacity }, style]}>
      {SPOTS.map(([x, y, size, rot], i) => (
        <View
          // eslint-disable-next-line react/no-array-index-key
          key={i}
          style={{ position: 'absolute', left: `${x}%`, top: `${y}%`, transform: [{ rotate: `${rot}deg` }] }}
        >
          <PawIcon size={size} color={color} />
        </View>
      ))}
    </View>
  );
});

export default PawIcon;
