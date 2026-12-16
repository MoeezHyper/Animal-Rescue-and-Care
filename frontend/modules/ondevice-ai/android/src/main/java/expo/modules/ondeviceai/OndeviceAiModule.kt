package expo.modules.ondeviceai

import android.content.Context
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.jni.NativeArrayBuffer
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.withContext
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicInteger
import kotlin.math.max

/**
 * Options of runImageModel().
 *
 * - `{ size, auto: true }` (what the app uses): ultralytics `LetterBox(size, auto=True, stride)`,
 *   i.e. the server's rectangular minimum letterbox; runs the model signature `h{H}_w{W}` for the
 *   resulting input shape.
 * - `{ height, width }`: centred letterbox to exactly height x width (`auto=False`).
 * - `{ size }` (legacy): centred square letterbox (`auto=False`).
 * maxDim / jpegQuality mirror the server's defaults.
 */
class ImageModelOptions : Record {
  /** Model image size: 640, or 768 for the cat eye-disease model (square / `auto` target). */
  @Field
  var size: Int = 640

  /** Explicit input height/width (both > 0 selects the exact-shape letterbox). */
  @Field
  var height: Int = 0

  @Field
  var width: Int = 0

  /** ultralytics `auto=True`: pad the short side only to a multiple of [stride]. */
  @Field
  var auto: Boolean = false

  @Field
  var stride: Int = 32

  /** Server IMAGE_MAX_DIM: longest side is Lanczos-capped to this before letterboxing (0 = off). */
  @Field
  var maxDim: Int = 640

  /** Server JPEG round trip quality before inference (0 = off). */
  @Field
  var jpegQuality: Int = 90
}

class AudioOptions : Record {
  @Field
  var sampleRate: Int = 16000

  /** Keep only the first N seconds (0 = no limit), like librosa.load(duration=N). */
  @Field
  var maxSeconds: Double = 0.0
}

class PdfOptions : Record {
  @Field
  var maxPages: Int = 10

  @Field
  var dpi: Double = 200.0

  @Field
  var maxDim: Double = 2400.0

  @Field
  var minAlnum: Int = 40
}

/**
 * Expo module "OndeviceAi": on-device building blocks for the app's AI features (YOLO image
 * models, YAMNet + audio head, ML Kit OCR, PDF page analysis). Pre/post-processing that is
 * pure math lives in JS (src/ondevice); this module does what needs native APIs or speed.
 *
 * Threading: async functions are dispatched by expo-modules-core on one shared serial queue
 * ("expo.modules.AsyncFunctionQueue") used by every Expo module. Inference takes up to seconds,
 * so each function immediately hops onto this module's own worker pool and frees that queue.
 * Each interpreter is additionally guarded by its own lock (interpreters are not thread-safe),
 * and every inference holds [ComputeGate]: calls may overlap (e.g. the breed model's image decode
 * while the cat/dog gate infers), but two multi-threaded inferences never run at once.
 */
class OndeviceAiModule : Module() {
  private val executor = Executors.newFixedThreadPool(WORKER_THREADS) { runnable ->
    Thread(runnable, "OndeviceAi-${threadCounter.incrementAndGet()}").apply { isDaemon = true }
  }
  private val dispatcher = executor.asCoroutineDispatcher()
  private val models = ModelRegistry(INTERPRETER_THREADS)
  private val textRecognizer = TextRecognizer()
  private val pdfAnalyzer = PdfAnalyzer()

  /**
   * Detector-prepared images (decode + EXIF + Lanczos cap + JPEG round trip) of local files, keyed
   * by path + size + mtime + options: the cat/dog gate and the feature model of one scan share
   * one decode (they request the same preparation), and a second scan of an unchanged file reuses
   * it. Values are immutable; a hit is byte-identical to decoding again (ImageCacheTest).
   */
  private val preparedImages = SingleFlightCache<PreparedImageKey, ImagePipeline.DetectorImage>(PREPARED_IMAGE_CACHE_SIZE)

  private val context: Context
    get() = appContext.reactContext
      ?: throw OndeviceAiException(ErrorCodes.MODEL, "The React context is not available.")

  override fun definition() = ModuleDefinition {
    Name("OndeviceAi")

    // Feature flags for the JS layer: multi-shape (one subgraph per letterbox shape) model files
    // must only be handed to a build that loads one shape at a time (see ModelRegistry).
    Function("capabilities") {
      listOf("rectLetterbox", "multiShapeModels", "unloadModel", "runModelBatch", "fileStamp", "warmUp", "sharedImageDecode")
    }

    // Identity of a local file's current content ("size:mtime"), or null (missing file, content://).
    // The JS layer uses it to check that a result computed ahead of time is still for this file.
    Function("fileStamp") { uri: String ->
      runCatching { FileStamp.of(UriUtils.localFile(UriUtils.parse(uri)))?.toString() }.getOrNull()
    }

    // Initialises an engine ahead of its first use: "text" (ML Kit recogniser) or "pdf" (PDFBox +
    // PdfRenderer). Best effort: resolves false instead of rejecting.
    AsyncFunction("warmUp") Coroutine { kind: String ->
      withContext(dispatcher) {
        runCatching {
          when (kind) {
            "text" -> textRecognizer.warmUp()
            "pdf" -> pdfAnalyzer.warmUp(context)
            else -> return@runCatching false
          }
          true
        }.getOrDefault(false)
      }
    }

    AsyncFunction("loadModel") Coroutine { uri: String ->
      onWorker(ErrorCodes.MODEL, "load the model") { models.load(context, uri) }
    }

    AsyncFunction("unloadModel") Coroutine { handle: String ->
      onWorker(ErrorCodes.MODEL, "unload the model") { models.unload(handle) }
    }

    AsyncFunction("runImageModel") Coroutine { handle: String, imageUri: String, options: ImageModelOptions ->
      onWorker(ErrorCodes.MODEL, "run the image model") { runImageModel(handle, imageUri, options) }
    }

    // `input` arrives as the raw bytes of a Float32Array (the JS wrapper passes a Uint8Array view),
    // copied once on the JS thread by expo-modules-core.
    AsyncFunction("runModel") Coroutine { handle: String, input: ByteArray, inputShape: List<Int> ->
      onWorker(ErrorCodes.MODEL, "run the model") { runModel(handle, input, inputShape) }
    }

    // `count` inputs of `inputShape` packed back to back (e.g. every YAMNet window of a clip): runs
    // them one by one, exactly like `count` runModel() calls, in a single bridge round trip.
    AsyncFunction("runModelBatch") Coroutine { handle: String, input: ByteArray, inputShape: List<Int>, count: Int ->
      onWorker(ErrorCodes.MODEL, "run the model") { runModelBatch(handle, input, inputShape, count) }
    }

    AsyncFunction("decodeAudio") Coroutine { uri: String, options: AudioOptions ->
      onWorker(ErrorCodes.AUDIO_DECODE, "decode audio") { decodeAudio(uri, options) }
    }

    AsyncFunction("recognizeText") Coroutine { uri: String ->
      onWorker(ErrorCodes.OCR, "recognise text") {
        val parsed = withErrorCode(ErrorCodes.OCR, "read image") { UriUtils.parse(uri) }
        textRecognizer.recognize(context, parsed)
      }
    }

    // Unexpected failures map to E_PDF_RENDER (server fallback), never to a user-facing PDF error.
    AsyncFunction("analyzePdf") Coroutine { uri: String, options: PdfOptions ->
      onWorker(ErrorCodes.PDF_RENDER, "analyse the PDF") {
        val parsed = withErrorCode(ErrorCodes.PDF_CORRUPT, "read PDF") { UriUtils.parse(uri) }
        pdfAnalyzer.analyze(
          context,
          parsed,
          PdfAnalyzer.Options(options.maxPages, options.dpi, options.maxDim, options.minAlnum)
        )
      }
    }

    OnDestroy {
      preparedImages.clear()
      models.closeAll()
      textRecognizer.close()
      executor.shutdown()
    }
  }

  /**
   * Runs [block] on the module's worker pool. Anything that is not already a coded error becomes
   * [code], so JS always sees one of the documented codes.
   */
  private suspend fun <T> onWorker(code: String, action: String, block: () -> T): T =
    withContext(dispatcher) { withErrorCode(code, action, block) }

  private fun runImageModel(handle: String, imageUri: String, options: ImageModelOptions): Map<String, Any?> {
    val model = models.get(handle)
    val size = options.size
    val explicit = options.height > 0 && options.width > 0
    if (size !in 32..4096 || (explicit && (options.height > 4096 || options.width > 4096)) || options.stride !in 1..1024) {
      throw OndeviceAiException(ErrorCodes.MODEL, "Invalid model input size $size (${options.height}x${options.width}).")
    }

    val t0 = System.nanoTime()
    val prepared = withErrorCode(ErrorCodes.IMAGE_DECODE, "decode image") {
      val uri = UriUtils.parse(imageUri)
      val stamp = FileStamp.of(UriUtils.localFile(uri))
      if (stamp == null) {
        ImagePipeline.prepareForDetector(context, uri, options.maxDim, options.jpegQuality)
      } else {
        preparedImages.get(PreparedImageKey(stamp, options.maxDim, options.jpegQuality)) {
          ImagePipeline.prepareForDetector(context, uri, options.maxDim, options.jpegQuality)
        }
      }
    }
    val image = prepared.image
    var plan = if (explicit) {
      ImagePipeline.planLetterbox(image.width, image.height, options.height, options.width, auto = false, stride = options.stride)
    } else {
      ImagePipeline.planLetterbox(image.width, image.height, size, size, auto = options.auto, stride = options.stride)
    }
    var mode = if (explicit) "exact" else if (options.auto) "rect" else "square"
    val t1 = System.nanoTime()
    var t2 = t1
    val output = synchronized(model.lock) {
      model.ensureOpen()
      val signature: String?
      if (model.isMultiShape) {
        signature = plan.signatureKey
        if (signature !in model.signatures) {
          throw OndeviceAiException(
            ErrorCodes.MODEL,
            "Model has no input shape ${plan.inputHeight}x${plan.inputWidth} (signature $signature)."
          )
        }
      } else {
        signature = null
        val expected = models.inputShapeLocked(model, null)
        if (expected.size != 4 || expected[3] != 3) {
          throw OndeviceAiException(ErrorCodes.MODEL, "Model expects input ${expected.contentToString()}, not an NHWC RGB image.")
        }
        if (expected[1] != plan.inputHeight || expected[2] != plan.inputWidth) {
          if (options.auto && !explicit && expected[1] == expected[2]) {
            // Older single-shape (square) model file: fall back to its square letterbox.
            plan = ImagePipeline.planLetterbox(image.width, image.height, expected[1], expected[2], auto = false, stride = options.stride)
            mode = "square-fallback"
          } else {
            throw OndeviceAiException(
              ErrorCodes.MODEL,
              "Model expects input ${expected.contentToString()}, not [1, ${plan.inputHeight}, ${plan.inputWidth}, 3]."
            )
          }
        }
      }
      val bytes = plan.inputWidth * plan.inputHeight * 3 * 4
      val input = model.imageInput?.takeIf { it.capacity() == bytes }
        ?: ByteBuffer.allocateDirect(bytes).order(ByteOrder.nativeOrder()).also { model.imageInput = it }
      ImagePipeline.letterboxInto(image, plan, input)
      t2 = System.nanoTime()
      ComputeGate.run { models.runLocked(model, input, null, intArrayOf(0), signature).first() }
    }
    val t3 = System.nanoTime()

    // The letterbox was computed on the capped (<= maxDim) image; fold the cap scale into the
    // ratio so that original_px = (input_px - pad) / ratio.
    val probe = prepared.probe
    val capScale = max(image.width, image.height).toDouble() / max(probe.width, probe.height)
    return mapOf(
      "output" to NativeArrayBuffer.wrap(output.data),
      "shape" to output.shape.toList(),
      "ratio" to plan.ratio * capScale,
      "padX" to plan.padLeft,
      "padY" to plan.padTop,
      "width" to probe.width,
      "height" to probe.height,
      "inputSize" to size,
      // Exact letterbox geometry (ultralytics scale_boxes works from these):
      "inputWidth" to plan.inputWidth,
      "inputHeight" to plan.inputHeight,
      "resizedWidth" to plan.resizedWidth,
      "resizedHeight" to plan.resizedHeight,
      // The image the server hands to ultralytics (EXIF-upright, capped, JPEG round-tripped).
      "preparedWidth" to image.width,
      "preparedHeight" to image.height,
      "letterbox" to mode,
      "signature" to plan.signatureKey,
      "timings" to mapOf(
        "decodeMs" to (t1 - t0) / 1e6,
        "letterboxMs" to (t2 - t1) / 1e6,
        "inferenceMs" to (t3 - t2) / 1e6
      )
    )
  }

  private fun runModel(handle: String, input: ByteArray, inputShape: List<Int>): Map<String, Any?> {
    val model = models.get(handle)
    val shape = inputShape.toIntArray()
    val count = shape.fold(1L) { acc, dim -> acc * dim }
    if (shape.isEmpty() || shape.any { it <= 0 } || count * 4 != input.size.toLong()) {
      throw OndeviceAiException(
        ErrorCodes.MODEL,
        "Input of ${input.size / 4} values does not match shape ${shape.contentToString()}."
      )
    }
    val buffer = ByteBuffer.allocateDirect(input.size).order(ByteOrder.nativeOrder())
    buffer.put(input)
    buffer.rewind()
    val t0 = System.nanoTime()
    val outputs = synchronized(model.lock) {
      model.ensureOpen()
      ComputeGate.run { models.runLocked(model, buffer, shape) }
    }
    val t1 = System.nanoTime()
    return mapOf(
      "outputs" to outputs.map { mapOf("data" to NativeArrayBuffer.wrap(it.data), "shape" to it.shape.toList()) },
      "timings" to mapOf("inferenceMs" to (t1 - t0) / 1e6)
    )
  }

  private fun runModelBatch(handle: String, input: ByteArray, inputShape: List<Int>, count: Int): Map<String, Any?> {
    val model = models.get(handle)
    val shape = inputShape.toIntArray()
    val itemCount = shape.fold(1L) { acc, dim -> acc * dim }
    if (shape.isEmpty() || shape.any { it <= 0 } || count !in 1..MAX_BATCH || itemCount * 4 * count != input.size.toLong()) {
      throw OndeviceAiException(
        ErrorCodes.MODEL,
        "Input of ${input.size / 4} values does not match $count x ${shape.contentToString()}."
      )
    }
    val t0 = System.nanoTime()
    val packed = synchronized(model.lock) {
      model.ensureOpen()
      ComputeGate.run {
        BatchPacking.run(input, count, (itemCount * 4).toInt()) { item -> models.runLocked(model, item, shape) }
      }
    }
    val t1 = System.nanoTime()
    return mapOf(
      "outputs" to packed.data.mapIndexed { i, data ->
        mapOf("data" to NativeArrayBuffer.wrap(data), "shape" to packed.shapes[i].toList())
      },
      "count" to count,
      "timings" to mapOf("inferenceMs" to (t1 - t0) / 1e6)
    )
  }

  private fun decodeAudio(uri: String, options: AudioOptions): Map<String, Any?> {
    if (options.sampleRate !in 1000..192_000) {
      throw OndeviceAiException(ErrorCodes.AUDIO_DECODE, "Invalid target sample rate ${options.sampleRate}.")
    }
    val maxSeconds = if (options.maxSeconds > 0) options.maxSeconds else DEFAULT_MAX_AUDIO_SECONDS
    val t0 = System.nanoTime()
    val parsed = withErrorCode(ErrorCodes.AUDIO_DECODE, "read audio") { UriUtils.parse(uri) }
    val audio = AudioDecoder.decode(context, parsed, options.sampleRate, maxSeconds, RESAMPLE_THREADS)
    val t1 = System.nanoTime()
    val bytes = ByteBuffer.allocateDirect(audio.samples.size * 4).order(ByteOrder.nativeOrder())
    bytes.asFloatBuffer().put(audio.samples)
    return mapOf(
      "samples" to NativeArrayBuffer.wrap(bytes),
      "sampleRate" to audio.sampleRate,
      "sourceSampleRate" to audio.sourceSampleRate,
      "channels" to audio.channels,
      "timings" to mapOf("decodeMs" to (t1 - t0) / 1e6)
    )
  }

  private companion object {
    /**
     * Concurrent native jobs: the two image-model calls of one scan (one decodes while the other
     * infers) plus a model load / warm-up. Inference itself is serialised by [ComputeGate].
     */
    const val WORKER_THREADS = 3

    /** Prepared detector images kept (one scan needs one; 2 covers a re-scan of the previous photo). */
    const val PREPARED_IMAGE_CACHE_SIZE = 2

    /** Upper bound of runModelBatch() items (30 s of audio is ~62 YAMNet windows). */
    const val MAX_BATCH = 4096

    /** Threads of the band-limited resampler (bit-identical for any count, see Resampler). */
    val RESAMPLE_THREADS = Runtime.getRuntime().availableProcessors().coerceIn(1, 4)

    /** CPU threads per interpreter (XNNPACK). */
    const val INTERPRETER_THREADS = 4

    /** Safety cap when the caller passes no maxSeconds (the server itself uses 30 s). */
    const val DEFAULT_MAX_AUDIO_SECONDS = 600.0

    val threadCounter = AtomicInteger()
  }
}
