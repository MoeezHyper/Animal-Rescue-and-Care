// Side-effect module: import it FIRST in App.js (right after
// react-native-gesture-handler) so every module loaded afterwards sees the
// Nunito-aware <Text>. See ./fonts.js for how and why.
import { applyGlobalFont } from './fonts';

applyGlobalFont();
