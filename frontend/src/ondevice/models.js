// Registry of the bundled on-device models (frontend/assets/models).
//
// TFLite files are Metro assets (metro.config.js adds 'tflite' to assetExts):
// expo-asset copies each one to a local file:// URI the first time it is used,
// then the native module loads it and returns a handle. Models are loaded
// lazily by the first feature that needs them and kept in a pool
// (runner.js createModelPool): the species gate + the latest feature's models
// stay loaded, other models are unloaded when another feature starts, and
// everything is unloaded when the app goes to the background (index.js).
// The RandomForest JSON dumps are plain JS modules, required only when the
// emotion pipeline first runs.
import { Asset } from 'expo-asset';
import { createModelMeta } from './modelMeta.js';
import { compileForest } from './rf.js';
import { createModelPool } from './runner.js';

const MODEL_ASSETS = {
  cat_dog_detection: require('../../assets/models/cat_dog_detection.tflite'),
  pet_breed: require('../../assets/models/pet_breed.tflite'),
  cat_eyes_disease: require('../../assets/models/cat_eyes_disease.tflite'),
  dog_eyes_disease: require('../../assets/models/dog_eyes_disease.tflite'),
  yamnet: require('../../assets/models/yamnet.tflite'),
  audio_head: require('../../assets/models/audio_head.tflite'),
};

// Lazy: these modules are ~0.5 MB each and only the emotion screens need them.
const FOREST_LOADERS = {
  cat: () => require('../../assets/models/cat_emotion_rf.json'),
  dog: () => require('../../assets/models/dog_emotion_rf.json'),
};

let metaCache = null;
/** Parsed models.json (input sizes, labels, YAMNet output index). */
export function getModelMeta() {
  if (!metaCache) {
    let json = null;
    try {
      json = require('../../assets/models/models.json');
    } catch {
      json = null; // fall back to app.py's constants
    }
    metaCache = createModelMeta(json);
  }
  return metaCache;
}

/** The model every image feature runs first; never dropped when switching features. */
export const SPECIES_GATE_MODEL = 'cat_dog_detection';

const pools = new WeakMap(); // native module -> pool

function poolFor(native) {
  let pool = pools.get(native);
  if (!pool) {
    pool = createModelPool({
      async load(key) {
        const asset = Asset.fromModule(MODEL_ASSETS[key]);
        await asset.downloadAsync();
        const uri = asset.localUri || asset.uri;
        if (!uri) throw Object.assign(new Error(`Model asset ${key} has no local file`), { code: 'E_MODEL' });
        return native.loadModel(uri);
      },
      unload: (handle) => (typeof native.unloadModel === 'function' ? native.unloadModel(handle) : null),
      alwaysKeep: [SPECIES_GATE_MODEL],
    });
    pools.set(native, pool);
  }
  return pool;
}

/**
 * Load (once) and return the native handle of a bundled model.
 * Rejects with the native error (code E_MODEL) or an asset error; a failed
 * load is not cached (the next call retries).
 */
export function getModelHandle(native, key) {
  if (!Object.prototype.hasOwnProperty.call(MODEL_ASSETS, key)) {
    return Promise.reject(Object.assign(new Error(`Unknown on-device model "${key}"`), { code: 'E_MODEL' }));
  }
  return poolFor(native).get(key);
}

/**
 * Keep only the species gate + `feature`'s models loaded (unloads the rest).
 * Call only when no run is using a model (index.js does it inside the queue).
 */
export function retainFeatureModels(native, feature) {
  return poolFor(native).retain(FEATURE_MODELS[feature] || []);
}

/** Unload every model (app in the background). Same calling rule as retainFeatureModels. */
export function unloadAllModels(native) {
  return poolFor(native).unloadAll();
}

/** Keys of the models currently loaded/loading (diagnostics, self-test). */
export function loadedModelKeys(native) {
  return poolFor(native).loadedKeys();
}

const forestCache = {};
/** The RandomForest dump for 'cat' | 'dog' ({classes, trees}). */
export function getForest(species) {
  if (!forestCache[species]) {
    const loader = FOREST_LOADERS[species];
    if (!loader) throw new Error(`No emotion model for ${species}`);
    const mod = loader();
    forestCache[species] = compileForest(mod && mod.default ? mod.default : mod);
  }
  return forestCache[species];
}

/** Model keys each feature needs (warm-up + which models stay loaded). */
export const FEATURE_MODELS = {
  breed: ['cat_dog_detection', 'pet_breed'],
  eyeCat: ['cat_dog_detection', 'cat_eyes_disease'],
  eyeDog: ['cat_dog_detection', 'dog_eyes_disease'],
  emotion: ['yamnet', 'audio_head'],
  imageSpecies: ['cat_dog_detection'],
  document: [],
};
