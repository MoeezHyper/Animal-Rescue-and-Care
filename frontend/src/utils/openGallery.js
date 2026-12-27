import { Platform, StatusBar } from 'react-native';
import * as ImagePicker from 'expo-image-picker';

// The gallery starts to slide up about this long after the call.
const SHEET_DELAY_MS = 250;
// A second tap this soon after the first is a double tap: the gallery is not up yet to cover the button.
const DOUBLE_TAP_MS = 1000;
let openedAt = 0;

/**
 * Open the phone's own photo gallery. Same options and result as launchImageLibraryAsync.
 * No permission is asked for: the system picker needs none, and asking would lock out
 * anyone who once said no. A double tap opens it once; the second call comes back as canceled.
 */
export async function openGallery(options) {
  if (Date.now() - openedAt < DOUBLE_TAP_MS) return { canceled: true, assets: null };
  openedAt = Date.now();
  // On iPhone the gallery is a sheet over a black backdrop, where dark status bar text
  // can't be seen: make it white while the sheet is up.
  let light = null;
  const timer = Platform.OS === 'ios' && !Platform.isPad
    ? setTimeout(() => {
      light = StatusBar.pushStackEntry({ barStyle: 'light-content', animated: true });
    }, SHEET_DELAY_MS)
    : null;
  try {
    return await ImagePicker.launchImageLibraryAsync(options);
  } finally {
    openedAt = 0;
    clearTimeout(timer);
    if (light) StatusBar.popStackEntry(light);
  }
}
