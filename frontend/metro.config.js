// Learn more: https://docs.expo.dev/guides/customizing-metro/
const { getDefaultConfig } = require('expo/metro-config');

const config = getDefaultConfig(__dirname);

// On-device AI models (assets/models/*.tflite) are bundled as assets and loaded at runtime via
// expo-asset -> file:// -> modules/ondevice-ai loadModel(). Keep every default extension.
if (!config.resolver.assetExts.includes('tflite')) {
  config.resolver.assetExts.push('tflite');
}

module.exports = config;
