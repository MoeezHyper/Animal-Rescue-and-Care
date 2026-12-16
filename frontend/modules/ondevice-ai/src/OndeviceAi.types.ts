/**
 * Public types of the "ondevice-ai" native module.
 *
 * Every async function rejects with an `OndeviceAiError` whose `code` is one of `OndeviceAiErrorCode`.
 */

export type OndeviceAiErrorCode =
  /** Native module missing (Expo Go, web, or a dev client built before the module was added). */
  | 'E_UNAVAILABLE'
  /** Model file / handle / tensor shape / inference problem. */
  | 'E_MODEL'
  /** Image unreadable, corrupt, unsupported or too large. */
  | 'E_IMAGE_DECODE'
  /** Audio unreadable or in a format this platform cannot decode (e.g. OGG/WEBM on iOS). */
  | 'E_AUDIO_DECODE'
  /** Text recognition failed or the image could not be read. */
  | 'E_OCR'
  /** PDF requires a user password. */
  | 'E_PDF_PASSWORD'
  /** PDF has no pages. */
  | 'E_PDF_EMPTY'
  /** PDF cannot be parsed. */
  | 'E_PDF_CORRUPT'
  /** PDF parsed but an image-only page could not be rendered here (server can usually do it). */
  | 'E_PDF_RENDER';

export interface OndeviceAiError extends Error {
  code: OndeviceAiErrorCode | string;
  /** The original native error. */
  cause?: unknown;
}

/** Float data coming back from native code is always exposed as a Float32Array. */
export type FloatData = Float32Array;

export interface ImageModelOptions {
  /** Model image size: 640 (or 768 for the cat eye-disease model). */
  size: number;
  /**
   * ultralytics `LetterBox(size, auto=True, stride)` = what the server's .pt predictor does: long
   * side scaled to `size`, short side padded only to a multiple of `stride`. Multi-shape models run
   * the signature `h{H}_w{W}` of the resulting shape. Default false (legacy square letterbox).
   */
  auto?: boolean;
  /** Stride for `auto` (default 32). */
  stride?: number;
  /** Exact input shape (centred letterbox to height x width, `auto=False`); overrides size/auto. */
  height?: number;
  width?: number;
  /** Longest side is Lanczos-capped to this before letterboxing, like the server (default 640, 0 = off). */
  maxDim?: number;
  /** JPEG quality of the server's re-encode round trip (default 90, 0 = off). */
  jpegQuality?: number;
}

export interface ImageModelResult {
  /** Output tensor 0, flattened (YOLOv8: [1, 4 + nc, N], boxes as normalised xywh of the square input). */
  output: FloatData;
  shape: number[];
  /**
   * Letterbox geometry relative to the ORIGINAL upright image:
   * original_px = (input_px - pad) / ratio, with input_px = normalised * size.
   */
  ratio: number;
  padX: number;
  padY: number;
  /** Original image size after EXIF orientation. */
  width: number;
  height: number;
  /** Model input shape actually used (rect letterbox: e.g. 480 x 640). */
  inputWidth?: number;
  inputHeight?: number;
  /** Size of the resized image inside the padded input. */
  resizedWidth?: number;
  resizedHeight?: number;
  /**
   * Size of the image the server hands to ultralytics (EXIF-upright, capped at maxDim, JPEG
   * round-tripped). ultralytics scale_boxes maps boxes into THIS image.
   */
  preparedWidth?: number;
  preparedHeight?: number;
  /** 'rect' | 'exact' | 'square' | 'square-fallback' (old single-shape model file). */
  letterbox?: string;
  /** Signature key of the input shape, e.g. 'h480_w640'. */
  signature?: string;
  /** Extra diagnostics (not part of the contract). */
  inputSize?: number;
  timings?: Record<string, number>;
}

export interface TensorOutput {
  data: FloatData;
  shape: number[];
}

export interface RunModelResult {
  outputs: TensorOutput[];
  timings?: Record<string, number>;
}

export interface RunModelBatchResult {
  /** One RunModelResult per input item, in input order (each equal to a separate runModel() call). */
  items: RunModelResult[];
  timings?: Record<string, number>;
}

/** Engines warmUp() can initialise ahead of first use. */
export type WarmUpKind = 'text' | 'pdf';

export interface DecodeAudioOptions {
  /** Target sample rate (16000 for YAMNet). */
  sampleRate: number;
  /** Keep only the first N seconds, like librosa.load(duration=N). */
  maxSeconds?: number;
}

export interface OcrLine {
  text: string;
  /** Recogniser confidence 0..1 (ML Kit line confidence / Apple Vision candidate confidence), null if unknown. */
  confidence: number | null;
  /** Corner points TL, TR, BR, BL in upright-image pixels. */
  corners: [number, number][];
  /** Line angle in degrees (Android only). */
  angle?: number;
}

export interface RecognizeTextResult {
  width: number;
  height: number;
  lines: OcrLine[];
  engine?: string;
  timings?: Record<string, number>;
}

export interface AnalyzePdfOptions {
  maxPages?: number;
  dpi?: number;
  maxDim?: number;
  minAlnum?: number;
}

export type PdfPage =
  | { source: 'text'; lines: string[]; index?: number }
  | { source: 'image'; imageUri: string; index?: number; width?: number; height?: number };

export interface AnalyzePdfResult {
  pageCount: number;
  truncated: boolean;
  pages: PdfPage[];
}

/** Shape of the raw native module (internal; use the wrapper functions). */
export interface NativeOndeviceAiModule {
  /** Feature flags (sync); missing in builds made before it existed. */
  capabilities?(): string[];
  loadModel(fileUri: string): Promise<string>;
  unloadModel(handle: string): Promise<boolean>;
  runImageModel(
    handle: string,
    imageUri: string,
    options: ImageModelOptions
  ): Promise<Omit<ImageModelResult, 'output'> & { output: unknown }>;
  runModel(
    handle: string,
    input: Uint8Array,
    inputShape: number[]
  ): Promise<{ outputs: { data: unknown; shape: number[] }[]; timings?: Record<string, number> }>;
  /** Capability 'runModelBatch'. Outputs are the items' outputs packed back to back per output index. */
  runModelBatch?(
    handle: string,
    input: Uint8Array,
    inputShape: number[],
    count: number
  ): Promise<{ outputs: { data: unknown; shape: number[] }[]; count: number; timings?: Record<string, number> }>;
  /** Capability 'fileStamp' (sync): "size:mtime" of a local file, null otherwise. */
  fileStamp?(uri: string): string | null;
  /** Capability 'warmUp'. Resolves false when the engine could not be initialised. */
  warmUp?(kind: string): Promise<boolean>;
  decodeAudio(
    uri: string,
    options: { sampleRate: number; maxSeconds: number }
  ): Promise<{ samples: unknown; sampleRate: number; sourceSampleRate: number; channels: number }>;
  recognizeText(imageUri: string): Promise<RecognizeTextResult>;
  analyzePdf(uri: string, options: Required<AnalyzePdfOptions>): Promise<AnalyzePdfResult>;
}
