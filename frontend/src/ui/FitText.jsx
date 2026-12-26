// One line of text that gets a little smaller when it doesn't fit, never below
// `minScale`; past that it ends in "…".
//   <FitText style={[type.number, { color }]} minScale={0.6}>{formatRs(total)}</FitText>
//   <FitText width={76} style={[type.h3, styles.center]}>{percent}%</FitText>   fixed box (rings)
//   <FitText fitTo="1,250" …>{shown}</FitText>   size for this text (count-ups, longest line)
//
// Use this instead of adjustsFontSizeToFit. iOS collapses that text to 4 pt when
// its box is a fraction of a pixel shorter than the line height, and neither
// platform keeps to minimumFontScale.
// The box fills the parent's width, so give the text textAlign: 'center' to centre it.
import React, { useState } from 'react';
import { StyleSheet, Text, View, useWindowDimensions } from 'react-native';

// Nunito ExtraBold advance widths (1/100 em) for ' ' to '~'; lighter faces are narrower.
const WIDTHS = [
  28, 26, 48, 60, 60, 95, 74, 26, 38, 38, 45, 60, 26, 44, 26, 33, 60, 60, 60, 60, 60, 60, 60, 60, 60, 60, 26, 26, 60,
  60, 60, 47, 95, 75, 70, 68, 77, 60, 57, 74, 78, 30, 37, 69, 57, 88, 75, 80, 66, 80, 70, 64, 63, 74, 73, 112, 68, 63,
  62, 38, 33, 38, 60, 50, 39, 56, 61, 48, 61, 55, 38, 62, 60, 27, 27, 56, 33, 89, 60, 59, 61, 61, 41, 49, 40, 59, 53,
  86, 56, 53, 48, 41, 30, 41, 60,
];
const OTHER = 66; // currency signs, bullets, accented letters

const textOf = (node) => {
  if (node == null || typeof node === 'boolean') return '';
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (typeof node === 'object') return textOf(node.props?.children);
  return String(node);
};

const widthOf = (text, fontSize, letterSpacing) => {
  let em = 0;
  for (const ch of text) em += WIDTHS[ch.codePointAt(0) - 32] ?? OTHER;
  return (em / 100) * fontSize + letterSpacing * text.length;
};

export function FitText({ children, style, minScale = 0.7, width, fitTo, wrapperStyle, numberOfLines = 1, ...rest }) {
  const { fontScale } = useWindowDimensions();
  const [measured, setMeasured] = useState(0);
  const { fontSize = 14, letterSpacing = 0 } = StyleSheet.flatten(style) || {};
  // 4% spare: Android rounds the font size up to a whole pixel, so the text comes out a bit wider.
  const room = (width || measured) * 0.96 - 1;
  const needed = widthOf((fitTo ?? textOf(children)).trim(), fontSize * (fontScale || 1), letterSpacing);
  const scale = room > 0 && needed > room ? Math.max(minScale, room / needed) : 1;
  return (
    <View
      style={[width ? { width } : styles.fill, wrapperStyle]}
      onLayout={width ? undefined : (e) => setMeasured(e.nativeEvent.layout.width)}
    >
      <Text {...rest} style={[style, scale < 1 && { fontSize: fontSize * scale }]} numberOfLines={numberOfLines}>
        {children}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({ fill: { alignSelf: 'stretch' } });

export default FitText;
