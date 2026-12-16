// Thin access layer over the local Expo module (frontend/modules/ondevice-ai).
//
// The module is optional at runtime: Expo Go, web and builds made before the
// module existed don't have it. Everything here degrades to "not available"
// instead of throwing, so callers can fall back to the server path.
import * as OndeviceAiModule from '../../modules/ondevice-ai';

// Support both `export default` and named exports from the module's index.ts.
const OndeviceAi = (OndeviceAiModule && OndeviceAiModule.default) || OndeviceAiModule || null;

const REQUIRED_METHODS = [
  'loadModel',
  'runImageModel',
  'runModel',
  'decodeAudio',
  'recognizeText',
  'analyzePdf',
];

/** The native module object, or null when it is missing/incomplete. */
export function getNative() {
  try {
    if (!OndeviceAi || typeof OndeviceAi.isAvailable !== 'function' || !OndeviceAi.isAvailable()) return null;
    for (const name of REQUIRED_METHODS) if (typeof OndeviceAi[name] !== 'function') return null;
    return OndeviceAi;
  } catch {
    return null;
  }
}

export const isNativeAvailable = () => getNative() !== null;

/** Native feature flags (e.g. 'multiShapeModels'); [] when unknown / older builds. */
export function getCapabilities(native) {
  try {
    const mod = native || getNative();
    if (mod && typeof mod.capabilities === 'function') {
      const value = mod.capabilities();
      return Array.isArray(value) ? value.map(String) : [];
    }
  } catch {
    // fall through
  }
  return [];
}
