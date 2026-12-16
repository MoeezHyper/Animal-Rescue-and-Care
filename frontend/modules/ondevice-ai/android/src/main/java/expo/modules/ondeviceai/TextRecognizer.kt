package expo.modules.ondeviceai

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Color
import android.net.Uri
import com.google.android.gms.tasks.Tasks
import com.google.mlkit.vision.common.InputImage
import com.google.mlkit.vision.text.Text
import com.google.mlkit.vision.text.TextRecognition
import com.google.mlkit.vision.text.TextRecognizer as MlKitTextRecognizer
import com.google.mlkit.vision.text.latin.TextRecognizerOptions
import java.util.concurrent.TimeUnit

/**
 * Text recognition with the bundled ML Kit Text Recognition v2 (Latin) model: fully offline, no
 * Google Play services needed (verified on the x86_64 emulator without Play Store).
 */
internal class TextRecognizer {
  /** Created on first use (loads the model); one instance for the module's lifetime. */
  private val recognizerDelegate = lazy { TextRecognition.getClient(TextRecognizerOptions.DEFAULT_OPTIONS) }
  private val recognizer: MlKitTextRecognizer by recognizerDelegate

  /**
   * Recognises text in the image at [uri]. The image is decoded by [ImagePipeline] (EXIF
   * orientation applied, transparency flattened onto white like the server), so the returned
   * corners are in upright-image pixels.
   */
  fun recognize(context: Context, uri: Uri): Map<String, Any?> {
    val t0 = System.nanoTime()
    val (bitmap, _) = try {
      ImagePipeline.decodeUprightBitmap(context, uri, MIN_OCR_LONG_SIDE)
    } catch (e: OndeviceAiException) {
      // Keep the documented E_OCR code for this function; preserve the decoder's message.
      throw OndeviceAiException(ErrorCodes.OCR, e.message ?: ImagePipeline.INVALID_IMAGE_MESSAGE, e)
    }
    try {
      val t1 = System.nanoTime()
      val text = withErrorCode(ErrorCodes.OCR, "recognise text") {
        // AsyncFunction bodies run on our worker threads, never the main thread, so blocking is fine.
        Tasks.await(recognizer.process(InputImage.fromBitmap(bitmap, 0)))
      }
      val t2 = System.nanoTime()
      return mapOf(
        "width" to bitmap.width,
        "height" to bitmap.height,
        "lines" to mapLines(text),
        "engine" to "mlkit-text-recognition-v2",
        "timings" to mapOf("decodeMs" to (t1 - t0) / 1e6, "ocrMs" to (t2 - t1) / 1e6)
      )
    } finally {
      bitmap.recycle()
    }
  }

  /**
   * Creates the ML Kit client and runs it once on a small blank image, so the first real
   * recognition does not pay for loading the recogniser (seconds on a cold start). The recogniser
   * keeps no state between images, so later results are unaffected.
   */
  fun warmUp() {
    val bitmap = Bitmap.createBitmap(WARM_UP_SIZE, WARM_UP_SIZE, Bitmap.Config.ARGB_8888)
    bitmap.eraseColor(Color.WHITE)
    // Bounded: the JS side runs the warm-up in its (serial) run queue, which has no time limit for
    // maintenance jobs, so a stuck recogniser must not hold back the scans queued behind it.
    // On timeout the bitmap is not recycled (ML Kit may still read it; the GC frees it later).
    Tasks.await(recognizer.process(InputImage.fromBitmap(bitmap, 0)), WARM_UP_TIMEOUT_S, TimeUnit.SECONDS)
    bitmap.recycle()
  }

  /** Releases the ML Kit client if it was ever created (never instantiates it just to close it). */
  fun close() {
    if (recognizerDelegate.isInitialized()) runCatching { recognizer.close() }
  }

  /** Lines in ML Kit's block order; corners are TL, TR, BR, BL in pixels. */
  private fun mapLines(text: Text): List<Map<String, Any?>> =
    text.textBlocks.flatMap { block ->
      block.lines.map { line ->
        val confidence = line.confidence
        mapOf(
          "text" to line.text,
          "confidence" to if (confidence.isNaN()) null else confidence.toDouble(),
          "angle" to line.angle.toDouble(),
          "corners" to (line.cornerPoints ?: emptyArray()).map { listOf(it.x.toDouble(), it.y.toDouble()) }
        )
      }
    }

  private companion object {
    /** JPEGs bigger than this (longest side) are DCT-downscaled at decode; the server OCRs <= 2400 px. */
    const val MIN_OCR_LONG_SIDE = 2400

    /** Blank warm-up image (ML Kit needs at least 32x32 pixels). */
    const val WARM_UP_SIZE = 64

    /** Longest a warm-up may take (a cold bundled-model load is a few seconds on the emulator). */
    const val WARM_UP_TIMEOUT_S = 20L
  }
}
