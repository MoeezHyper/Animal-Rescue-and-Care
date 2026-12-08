// Nunito font loading + the global default font for <Text>.
//
// Why a patch? On React Native 0.83 / React 19, `Text` is a plain function
// component, and React 19 ignores `defaultProps` on function components, so
// the old `Text.defaultProps.style = {...}` trick no longer works. The Text
// module's own `default` export is a read-only getter in Metro bundles, so it
// cannot be replaced either.
// What DOES work: `react-native`'s index exports every component through
// configurable object-literal getters (`get Text() {…}`), and app code compiles
// `import { Text } from 'react-native'` to a live `_reactNative.Text` lookup.
// We redefine that one getter to return a thin wrapper that adds the right
// Nunito face — every screen picks it up without being edited.
// (RN-internal components that import Text by file path keep the system font.)
//
// Rules the wrapper follows:
//   • a style with an explicit `fontFamily` is left untouched (icons, monospace…)
//   • `fontWeight` is mapped to the matching Nunito face (400/600/700/800) and
//     then reset to 'normal' so Android does not fake-bold a bold face
//   • nested <Text> without its own weight inherits the parent's face
//   • nothing changes until fonts actually loaded (`setFontsReady(true)`)
//
// <TextInput> is NOT patched (it has statics and is wrapped by libraries).
// Use the Input primitive, or add `type.body` to raw TextInputs.
import React from 'react';
import { StyleSheet } from 'react-native';
import {
  Nunito_400Regular,
  Nunito_600SemiBold,
  Nunito_700Bold,
  Nunito_800ExtraBold,
} from '@expo-google-fonts/nunito';
import { familyForWeight } from './tokens';

export const FONT_MAP = {
  Nunito_400Regular,
  Nunito_600SemiBold,
  Nunito_700Bold,
  Nunito_800ExtraBold,
};

let fontsReady = false;
export const setFontsReady = (v) => {
  fontsReady = !!v;
};
export const areFontsReady = () => fontsReady;

let patched = false;

export function applyGlobalFont() {
  if (patched) return true;
  try {
    // eslint-disable-next-line global-require
    const RNIndex = require('react-native');
    const OriginalText = RNIndex.Text;
    if (typeof OriginalText !== 'function') return false;
    const TextAncestor = RNIndex.unstable_TextAncestorContext;

    function NunitoText(props) {
      const insideText = TextAncestor ? React.useContext(TextAncestor) : false;
      if (!fontsReady) return React.createElement(OriginalText, props);
      const flat = StyleSheet.flatten(props.style);
      if (flat && flat.fontFamily) return React.createElement(OriginalText, props);
      const weight = flat ? flat.fontWeight : undefined;
      // Nested text with no weight of its own: inherit parent's face.
      if (insideText && weight == null) return React.createElement(OriginalText, props);
      return React.createElement(OriginalText, {
        ...props,
        style: [props.style, { fontFamily: familyForWeight(weight), fontWeight: 'normal' }],
      });
    }
    NunitoText.displayName = 'Text';

    const desc = Object.getOwnPropertyDescriptor(RNIndex, 'Text');
    if (desc && !desc.configurable) {
      if (__DEV__) console.warn('[fonts] react-native Text export is not configurable; use AppText/type tokens.');
      return false;
    }
    Object.defineProperty(RNIndex, 'Text', {
      configurable: true,
      enumerable: true,
      get: () => NunitoText,
    });
    patched = RNIndex.Text === NunitoText;
    if (!patched && __DEV__) console.warn('[fonts] Global Nunito default could not be applied; use AppText/type tokens.');
    return patched;
  } catch (e) {
    if (__DEV__) console.warn('[fonts] applyGlobalFont failed:', e?.message);
    return false;
  }
}
