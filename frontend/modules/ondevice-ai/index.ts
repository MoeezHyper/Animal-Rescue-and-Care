// Local Expo module "ondevice-ai" (autolinked from frontend/modules).
//
//   import * as OndeviceAi from '../../modules/ondevice-ai';
//   if (OndeviceAi.isAvailable()) { const handle = await OndeviceAi.loadModel(localUri); ... }
//
// All functions are async (except isAvailable) and reject with an Error carrying `.code`
// (see OndeviceAiErrorCode). Float tensors/audio come back as Float32Array.
export {
  analyzePdf,
  capabilities,
  decodeAudio,
  fileStamp,
  isAvailable,
  loadModel,
  recognizeText,
  runImageModel,
  runModel,
  runModelBatch,
  toFloat32Array,
  unloadModel,
  warmUp,
} from './src/OndeviceAiModule';

export type {
  AnalyzePdfOptions,
  AnalyzePdfResult,
  DecodeAudioOptions,
  FloatData,
  ImageModelOptions,
  ImageModelResult,
  OcrLine,
  OndeviceAiError,
  OndeviceAiErrorCode,
  PdfPage,
  RecognizeTextResult,
  RunModelBatchResult,
  RunModelResult,
  TensorOutput,
  WarmUpKind,
} from './src/OndeviceAi.types';
