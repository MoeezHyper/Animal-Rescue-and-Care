import { requireOptionalNativeModule } from 'expo-modules-core';

import type {
  AnalyzePdfOptions,
  AnalyzePdfResult,
  DecodeAudioOptions,
  FloatData,
  ImageModelOptions,
  ImageModelResult,
  NativeOndeviceAiModule,
  OndeviceAiError,
  RecognizeTextResult,
  RunModelBatchResult,
  RunModelResult,
  WarmUpKind,
} from './OndeviceAi.types';

// null in Expo Go, on web, and in dev clients built before this module existed.
const Native = requireOptionalNativeModule<NativeOndeviceAiModule>('OndeviceAi');

const CAUSE_SEPARATOR = '→ Caused by: ';

function makeError(code: string, message: string, cause?: unknown): OndeviceAiError {
  const error = new Error(message) as OndeviceAiError;
  error.name = 'OndeviceAiError';
  error.code = code;
  if (cause !== undefined) error.cause = cause;
  return error;
}

/**
 * Native rejections arrive as "Call to function 'OndeviceAi.x' has been rejected.\n→ Caused by: <msg>".
 * Keep the code and expose only <msg>.
 */
function normalizeError(error: unknown): OndeviceAiError {
  const raw = error as { code?: unknown; message?: unknown } | null | undefined;
  const code = typeof raw?.code === 'string' && raw.code ? raw.code : 'E_UNKNOWN';
  let message = typeof raw?.message === 'string' ? raw.message : String(error);
  const start = message.indexOf(CAUSE_SEPARATOR);
  if (start >= 0) {
    message = message.slice(start + CAUSE_SEPARATOR.length);
    const nested = message.indexOf(CAUSE_SEPARATOR);
    if (nested >= 0) message = message.slice(0, nested);
  }
  return makeError(code, message.trim() || 'On-device AI failed.', error);
}

function requireNative(): NativeOndeviceAiModule {
  if (!Native) {
    throw makeError('E_UNAVAILABLE', 'On-device AI is not available in this build of the app.');
  }
  return Native;
}

async function call<T>(fn: (native: NativeOndeviceAiModule) => Promise<T>): Promise<T> {
  const native = requireNative(); // throws inside the async function -> rejected promise
  try {
    return await fn(native);
  } catch (error) {
    throw normalizeError(error);
  }
}

/**
 * Native code returns float buffers as an ArrayBuffer (Android) or a Uint8Array (iOS, from Data).
 * Older/other paths may give a plain number[]. Always hand out a Float32Array.
 */
export function toFloat32Array(value: unknown): Float32Array {
  if (value instanceof Float32Array) return value;
  if (value instanceof ArrayBuffer) return new Float32Array(value);
  if (ArrayBuffer.isView(value)) {
    const view = value as ArrayBufferView;
    if (view.byteOffset % 4 === 0 && view.byteLength % 4 === 0) {
      return new Float32Array(view.buffer, view.byteOffset, view.byteLength / 4);
    }
    // Unaligned view: copy the bytes into a fresh buffer first.
    const bytes = new Uint8Array(view.buffer, view.byteOffset, view.byteLength - (view.byteLength % 4));
    return new Float32Array(bytes.slice().buffer);
  }
  if (Array.isArray(value)) return Float32Array.from(value as number[]);
  throw makeError('E_MODEL', 'Native module returned an unexpected tensor type.');
}

function toFloatInput(input: ArrayLike<number> | Float32Array): Float32Array {
  return input instanceof Float32Array ? input : Float32Array.from(input as ArrayLike<number>);
}

/** True when the native module is linked into this build (sync; false on Expo Go / web). */
export function isAvailable(): boolean {
  return Native != null;
}

/**
 * Native feature flags, e.g. 'multiShapeModels' (one interpreter per letterbox shape of a
 * multi-signature model) and 'rectLetterbox'. [] for builds that predate the function.
 */
export function capabilities(): string[] {
  try {
    const value = Native && typeof Native.capabilities === 'function' ? Native.capabilities() : [];
    return Array.isArray(value) ? value.map(String) : [];
  } catch {
    return [];
  }
}

/** Loads a .tflite model from a file:// (or content://) URI. Cached by path; returns a handle. */
export function loadModel(fileUri: string): Promise<string> {
  return call((native) => native.loadModel(fileUri));
}

/** Releases a model loaded with loadModel(). */
export function unloadModel(handle: string): Promise<boolean> {
  return call((native) => native.unloadModel(handle));
}

/**
 * Decodes the image (EXIF orientation, RGB), caps it at 640 px with Lanczos + JPEG q90 round trip
 * (like the server), letterboxes it (pad 114, centred, /255, NHWC) and runs the model:
 * `auto: true` = the server's rectangular ultralytics letterbox (multi-shape models), otherwise a
 * size x size square (or the explicit height x width).
 */
export function runImageModel(
  handle: string,
  imageUri: string,
  options: ImageModelOptions
): Promise<ImageModelResult> {
  const nativeOptions = {
    size: Math.round(options.size),
    auto: options.auto === true,
    stride: Math.round(options.stride ?? 32),
    height: Math.round(options.height ?? 0),
    width: Math.round(options.width ?? 0),
    maxDim: options.maxDim ?? 640,
    jpegQuality: options.jpegQuality ?? 90,
  };
  return call(async (native) => {
    const result = await native.runImageModel(handle, imageUri, nativeOptions);
    return { ...result, output: toFloat32Array(result.output) };
  });
}

/** Runs a single-input float32 model (e.g. YAMNet [15600], audio head [1, 1024]). */
export function runModel(
  handle: string,
  input: ArrayLike<number> | Float32Array,
  inputShape: number[]
): Promise<RunModelResult> {
  return call(async (native) => {
    const floats = toFloatInput(input);
    const expected = inputShape.reduce((acc, dim) => acc * dim, 1);
    if (floats.length !== expected) {
      throw makeError('E_MODEL', `Input has ${floats.length} values but shape [${inputShape.join(', ')}] needs ${expected}.`);
    }
    const bytes = new Uint8Array(floats.buffer, floats.byteOffset, floats.byteLength);
    const result = await native.runModel(handle, bytes, inputShape.map((d) => Math.round(d)));
    return {
      ...result,
      outputs: result.outputs.map((out) => ({ data: toFloat32Array(out.data), shape: out.shape })),
    };
  });
}

/**
 * Runs a single-input float32 model on `count` inputs of `inputShape` packed back to back in
 * `input` (e.g. every YAMNet window of a clip) in one native call. Each item gets exactly what a
 * separate runModel() call would; only the bridge round trips are saved. Needs the 'runModelBatch'
 * capability (rejects with E_UNAVAILABLE otherwise).
 */
export function runModelBatch(
  handle: string,
  input: Float32Array,
  inputShape: number[],
  count: number
): Promise<RunModelBatchResult> {
  return call(async (native) => {
    if (typeof native.runModelBatch !== 'function') {
      throw makeError('E_UNAVAILABLE', 'runModelBatch is not available in this build of the app.');
    }
    const per = inputShape.reduce((acc, dim) => acc * dim, 1);
    if (!(count > 0) || input.length !== per * count) {
      throw makeError('E_MODEL', `Input has ${input.length} values but ${count} x [${inputShape.join(', ')}] needs ${per * count}.`);
    }
    const bytes = new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
    const result = await native.runModelBatch!(handle, bytes, inputShape.map((d) => Math.round(d)), Math.round(count));
    const packed = result.outputs.map((out) => ({ data: toFloat32Array(out.data), shape: out.shape }));
    const items: RunModelResult[] = [];
    for (let i = 0; i < count; i++) {
      items.push({
        outputs: packed.map((out) => {
          const size = out.data.length / count;
          // A copy per item: same standalone Float32Array a runModel() call returns.
          return { data: out.data.slice(i * size, (i + 1) * size), shape: out.shape };
        }),
      });
    }
    return { items, timings: result.timings };
  });
}

/**
 * Identity ("size:mtime") of a local file's current content, or null (content:// URI, missing
 * file, or a build without the 'fileStamp' capability). Sync.
 */
export function fileStamp(uri: string): string | null {
  try {
    const value = Native && typeof Native.fileStamp === 'function' ? Native.fileStamp(uri) : null;
    return typeof value === 'string' && value ? value : null;
  } catch {
    return null;
  }
}

/** Initialises an engine ahead of its first use ('text' = OCR, 'pdf'). Never rejects. */
export async function warmUp(kind: WarmUpKind): Promise<boolean> {
  try {
    if (!Native || typeof Native.warmUp !== 'function') return false;
    return (await Native.warmUp(kind)) === true;
  } catch {
    return false;
  }
}

/** Decodes an audio file to mono float32 [-1, 1] resampled (band-limited) to options.sampleRate. */
export function decodeAudio(uri: string, options: DecodeAudioOptions): Promise<FloatData> {
  return call(async (native) => {
    const result = await native.decodeAudio(uri, {
      sampleRate: Math.round(options.sampleRate ?? 16000),
      maxSeconds: options.maxSeconds ?? 0,
    });
    return toFloat32Array(result.samples);
  });
}

/** On-device text recognition (ML Kit on Android, Apple Vision on iOS). */
export function recognizeText(imageUri: string): Promise<RecognizeTextResult> {
  return call((native) => native.recognizeText(imageUri));
}

/**
 * Splits a PDF into text-layer pages and rendered image pages (PNG in the cache) using the
 * server's rules (<= maxPages pages, text layer when it has >= minAlnum letters/digits).
 */
export function analyzePdf(uri: string, options: AnalyzePdfOptions = {}): Promise<AnalyzePdfResult> {
  return call((native) =>
    native.analyzePdf(uri, {
      maxPages: options.maxPages ?? 10,
      dpi: options.dpi ?? 200,
      maxDim: options.maxDim ?? 2400,
      minAlnum: options.minAlnum ?? 40,
    })
  );
}
