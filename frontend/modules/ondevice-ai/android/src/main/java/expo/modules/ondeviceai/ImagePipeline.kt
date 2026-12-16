package expo.modules.ondeviceai

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Matrix
import android.net.Uri
import androidx.exifinterface.media.ExifInterface
import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.PI
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sin

/** An opaque RGB image; each pixel is packed as 0x00RRGGBB. */
internal class RgbImage(val width: Int, val height: Int, val pixels: IntArray)

/** Header information of an image file: stored size, EXIF orientation (1..8) and MIME type. */
internal class ImageProbe(
  val storedWidth: Int,
  val storedHeight: Int,
  val orientation: Int,
  val mimeType: String?
) {
  /** EXIF orientations 5..8 swap width and height. */
  val swapsAxes: Boolean get() = orientation in 5..8

  /** Width/height of the upright image (what PIL's `ImageOps.exif_transpose` produces). */
  val width: Int get() = if (swapsAxes) storedHeight else storedWidth
  val height: Int get() = if (swapsAxes) storedWidth else storedHeight
}

/** Letterbox geometry: model-input pixel = image pixel * [ratio] + pad. */
internal class LetterboxGeometry(val ratio: Double, val padX: Int, val padY: Int)

/**
 * One ultralytics `LetterBox` call worked out in advance (all sizes in pixels):
 * the image is resized to [resizedWidth] x [resizedHeight] and placed at ([padLeft], [padTop]) on
 * an [inputWidth] x [inputHeight] canvas filled with 114.
 */
internal class LetterboxPlan(
  val inputWidth: Int,
  val inputHeight: Int,
  val resizedWidth: Int,
  val resizedHeight: Int,
  val padLeft: Int,
  val padTop: Int,
  val ratio: Double
) {
  /** Signature key of the multi-shape model that takes this input shape. */
  val signatureKey: String get() = "h${inputHeight}_w$inputWidth"
}

/**
 * Image preprocessing that mirrors the Flask service (ai-services/app.py) as closely as practical:
 *
 * 1. `decode_image_rgb`: decode, apply EXIF orientation, flatten transparency onto white, RGB.
 *    Pixel values are read raw (no colour-space conversion), like PIL which ignores ICC profiles.
 * 2. `prepare_inference_image`: cap the longest side at IMAGE_MAX_DIM (640) with Lanczos
 *    (PIL's separable, 8-bit fixed-point implementation), then a JPEG quality-90 round trip
 *    (the server re-encodes before OpenCV decodes it; the breed model is sensitive to that).
 * 3. ultralytics `LetterBox(auto=False)`: cv2.resize INTER_LINEAR to round(w*r) x round(h*r),
 *    centred padding with value 114 split as round(d-0.1)/round(d+0.1), RGB, /255, NHWC float32.
 *
 * Detector input: JPEGs are DCT-downscaled at decode time (inSampleSize = libjpeg scaled IDCT)
 * exactly when the server's `decode_image_rgb` uses PIL's `Image.draft` (> 24 MP and longest side
 * > 2 x IMAGE_MAX_DIM), with the same scale factor; every other JPEG is decoded at full size like
 * the server. Pre-scaling ordinary 9-12 MP photos as well shifted breed confidence by ~0.045 on a
 * real photo, so it must not be done. To keep full-size decodes off the Java heap, the raw pixels
 * are copied to native memory and the horizontal Lanczos pass runs row by row while unpacking.
 */
internal object ImagePipeline {
  const val INVALID_IMAGE_MESSAGE = "Invalid or unsupported image file. Please upload a JPEG, PNG or WEBP photo."

  /** Same limit as the server's MAX_IMAGE_PIXELS (checked from the header before decoding). */
  private const val MAX_IMAGE_PIXELS = 100_000_000L

  /**
   * Server DRAFT_DECODE_MIN_PIXELS: only JPEGs above this are draft-decoded. Non-JPEG images above
   * it are point-subsampled at decode time purely to bound memory (the server decodes them fully).
   */
  private const val SUBSAMPLE_MIN_PIXELS = 24_000_000L

  private const val PAD_VALUE = 114

  // ---------------------------------------------------------------------------------------------
  // Decoding
  // ---------------------------------------------------------------------------------------------

  fun probe(context: Context, uri: Uri): ImageProbe {
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    withErrorCode(ErrorCodes.IMAGE_DECODE, "read image") {
      UriUtils.openInputStream(context, uri).use { BitmapFactory.decodeStream(it, null, bounds) }
    }
    val width = bounds.outWidth
    val height = bounds.outHeight
    if (width <= 0 || height <= 0) {
      throw OndeviceAiException(ErrorCodes.IMAGE_DECODE, INVALID_IMAGE_MESSAGE)
    }
    if (width.toLong() * height > MAX_IMAGE_PIXELS) {
      throw OndeviceAiException(
        ErrorCodes.IMAGE_DECODE,
        "Image is too large (${width}x$height). Please upload a photo under ${MAX_IMAGE_PIXELS / 1_000_000} megapixels."
      )
    }
    val orientation = try {
      UriUtils.openInputStream(context, uri).use { stream ->
        ExifInterface(stream).getAttributeInt(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL)
      }
    } catch (_: Throwable) {
      ExifInterface.ORIENTATION_NORMAL // no / unreadable EXIF: PIL's exif_transpose is a no-op too
    }
    return ImageProbe(width, height, if (orientation in 1..8) orientation else 1, bounds.outMimeType)
  }

  /**
   * The scale PIL's `JpegImageFile.draft` picks in the server's `decode_image_rgb` (1 = full
   * decode). Server: draft only when `width * height > DRAFT_DECODE_MIN_PIXELS` and
   * `max(w, h) > 2 * max_dim`, requesting `(int(w * s), int(h * s))` with `s = max_dim / max(w, h)`;
   * PIL then uses the largest of 8/4/2/1 that is <= `min(w // req_w, h // req_h)`.
   * Sizes are the stored (pre-EXIF) ones, like `image.size` before `exif_transpose`. (internal for tests)
   */
  internal fun serverDraftScale(storedWidth: Int, storedHeight: Int, isJpeg: Boolean, maxDim: Int): Int {
    if (!isJpeg || maxDim <= 0) return 1
    val longSide = max(storedWidth, storedHeight)
    if (storedWidth.toLong() * storedHeight <= SUBSAMPLE_MIN_PIXELS || longSide <= 2 * maxDim) return 1
    val scale = maxDim.toDouble() / longSide
    val requestW = max(1, (storedWidth * scale).toInt())
    val requestH = max(1, (storedHeight * scale).toInt())
    val limit = min(storedWidth / requestW, storedHeight / requestH)
    return intArrayOf(8, 4, 2, 1).first { limit >= it }
  }

  /** Decode-time subsampling for the detector path (see the class comment). */
  private fun detectorSampleSize(probe: ImageProbe, maxDim: Int): Int {
    if (probe.mimeType == "image/jpeg") {
      return serverDraftScale(probe.storedWidth, probe.storedHeight, isJpeg = true, maxDim = maxDim)
    }
    return if (maxDim > 0) sampleSizeFor(probe, 2 * maxDim) else 1
  }

  /** Largest power-of-two subsampling that keeps the stored longest side >= [minLongSide]. */
  private fun sampleSizeFor(probe: ImageProbe, minLongSide: Int): Int {
    val pixels = probe.storedWidth.toLong() * probe.storedHeight
    // JPEG subsampling is DCT scaling (a proper low-pass); other formats are point-sampled, so
    // only do it when memory requires.
    if (probe.mimeType != "image/jpeg" && pixels <= SUBSAMPLE_MIN_PIXELS) {
      return 1
    }
    val longSide = max(probe.storedWidth, probe.storedHeight)
    var sample = 1
    while (longSide / (sample * 2) >= minLongSide) {
      sample *= 2
    }
    return sample
  }

  private fun decodeBitmap(context: Context, uri: Uri, sampleSize: Int, premultiplied: Boolean): Bitmap {
    val options = BitmapFactory.Options().apply {
      inSampleSize = sampleSize
      inPreferredConfig = Bitmap.Config.ARGB_8888
      inPremultiplied = premultiplied
      // inPreferredColorSpace stays null: the decoder keeps the embedded colour space, so the
      // raw values match PIL (which ignores ICC profiles).
    }
    val bitmap = withErrorCode(ErrorCodes.IMAGE_DECODE, "decode image") {
      UriUtils.openInputStream(context, uri).use { BitmapFactory.decodeStream(it, null, options) }
    } ?: throw OndeviceAiException(ErrorCodes.IMAGE_DECODE, INVALID_IMAGE_MESSAGE)
    if (bitmap.config == Bitmap.Config.ARGB_8888) {
      return bitmap
    }
    // Defensive: the raw-byte reader below assumes 4-byte RGBA pixels.
    val converted = bitmap.copy(Bitmap.Config.ARGB_8888, false)
    bitmap.recycle()
    return converted ?: throw OndeviceAiException(ErrorCodes.IMAGE_DECODE, INVALID_IMAGE_MESSAGE)
  }

  /**
   * Decodes [uri] in its stored orientation as opaque RGB (transparency flattened onto white,
   * like the server). Pixels are copied raw, without colour-space conversion.
   *
   * [targetFor] gives the stored-orientation target size for the decoded size. The FIRST Lanczos
   * pass is applied while unpacking, so a full-size decode never needs a full-size IntArray: the
   * raw bytes live in native memory (direct buffer) and the bitmap is freed right after the copy.
   * The caller finishes with [resizeLanczos], which then only runs the remaining axis.
   *
   * PIL resizes the UPRIGHT image horizontally first, then vertically, rounding to 8 bits in
   * between, so the pass order changes the result. For EXIF orientations 5..8 (axes swapped) the
   * upright horizontal axis is the stored vertical axis: pass [verticalFirst] = true there. (Only
   * axis reversals remain, and PIL's Lanczos windows are mirror-symmetric, so the result equals
   * PIL's `exif_transpose` followed by `resize`.)
   */
  private fun decodeStoredRgb(
    context: Context,
    uri: Uri,
    sampleSize: Int,
    verticalFirst: Boolean,
    targetFor: (decodedWidth: Int, decodedHeight: Int) -> Pair<Int, Int>
  ): RgbImage {
    val bitmap = decodeBitmap(context, uri, sampleSize, premultiplied = false)
    val width = bitmap.width
    val height = bitmap.height
    val (targetWidth, targetHeight) = try {
      targetFor(width, height)
    } catch (e: Throwable) {
      bitmap.recycle()
      throw e
    }
    val rowBytes = bitmap.rowBytes
    val flattenAlpha = bitmap.hasAlpha()
    val raw = try {
      ByteBuffer.allocateDirect(bitmap.byteCount).also { bitmap.copyPixelsToBuffer(it) }
    } finally {
      bitmap.recycle()
    }
    val rowRgba = ByteArray(width * 4)
    if (verticalFirst && targetHeight != height) {
      return lanczosVertical(width, height, targetHeight) { y, dst, offset ->
        raw.position(y * rowBytes)
        raw.get(rowRgba, 0, rowRgba.size)
        unpackRgbaRow(rowRgba, width, flattenAlpha, dst, offset)
      }
    }
    if (targetWidth == width) {
      val pixels = IntArray(width * height)
      for (y in 0 until height) {
        raw.position(y * rowBytes)
        raw.get(rowRgba, 0, rowRgba.size)
        unpackRgbaRow(rowRgba, width, flattenAlpha, pixels, y * width)
      }
      return RgbImage(width, height, pixels)
    }
    val coefficients = lanczosCoefficients(width, targetWidth)
    val row = IntArray(width)
    val out = IntArray(targetWidth * height)
    for (y in 0 until height) {
      raw.position(y * rowBytes)
      raw.get(rowRgba, 0, rowRgba.size)
      unpackRgbaRow(rowRgba, width, flattenAlpha, row, 0)
      lanczosRow(row, 0, coefficients, targetWidth, out, y * targetWidth)
    }
    return RgbImage(targetWidth, height, out)
  }

  /** Reads an ARGB_8888 bitmap's raw RGBA bytes into packed RGB, optionally compositing on white. */
  private fun bitmapToRgb(bitmap: Bitmap, flattenAlpha: Boolean): RgbImage {
    val width = bitmap.width
    val height = bitmap.height
    val raw = ByteBuffer.allocate(bitmap.byteCount)
    bitmap.copyPixelsToBuffer(raw) // raw R,G,B,A bytes in the bitmap's own colour space
    val bytes = raw.array()
    val pixels = IntArray(width * height)
    val rowBytes = bitmap.rowBytes
    val rowRgba = ByteArray(width * 4)
    for (y in 0 until height) {
      System.arraycopy(bytes, y * rowBytes, rowRgba, 0, rowRgba.size)
      unpackRgbaRow(rowRgba, width, flattenAlpha, pixels, y * width)
    }
    return RgbImage(width, height, pixels)
  }

  /** One row of raw RGBA bytes -> packed RGB at [out]+[outOffset], optionally composited on white. */
  private fun unpackRgbaRow(rgba: ByteArray, width: Int, flattenAlpha: Boolean, out: IntArray, outOffset: Int) {
    var o = 0
    for (x in 0 until width) {
      var r = rgba[o].toInt() and 0xFF
      var g = rgba[o + 1].toInt() and 0xFF
      var b = rgba[o + 2].toInt() and 0xFF
      if (flattenAlpha) {
        val a = rgba[o + 3].toInt() and 0xFF
        if (a != 255) {
          // Unpremultiplied colour over white: c*a/255 + 255*(1-a/255), rounded.
          val inv = 255 - a
          r = (r * a + 255 * inv + 127) / 255
          g = (g * a + 255 * inv + 127) / 255
          b = (b * a + 255 * inv + 127) / 255
        }
      }
      out[outOffset + x] = (r shl 16) or (g shl 8) or b
      o += 4
    }
  }

  private fun rgbToBitmap(image: RgbImage): Bitmap {
    val bytes = ByteArray(image.width * image.height * 4)
    var o = 0
    for (p in image.pixels) {
      bytes[o] = (p shr 16).toByte()
      bytes[o + 1] = (p shr 8).toByte()
      bytes[o + 2] = p.toByte()
      bytes[o + 3] = 0xFF.toByte()
      o += 4
    }
    val bitmap = Bitmap.createBitmap(image.width, image.height, Bitmap.Config.ARGB_8888)
    bitmap.copyPixelsFromBuffer(ByteBuffer.wrap(bytes))
    return bitmap
  }

  // ---------------------------------------------------------------------------------------------
  // Detector input (YOLO)
  // ---------------------------------------------------------------------------------------------

  /** Upright RGB image capped at [maxDim] and JPEG round-tripped, plus the original geometry. */
  class DetectorImage(val image: RgbImage, val probe: ImageProbe)

  /**
   * Server `prepare_inference_image` cap of an upright decoded size (internal for tests):
   * scale = IMAGE_MAX_DIM / max_dim; new_size = (max(1, int(w * scale)), max(1, int(h * scale))).
   */
  internal fun serverCapSize(width: Int, height: Int, maxDim: Int): Pair<Int, Int> {
    val longSide = max(width, height)
    if (maxDim <= 0 || longSide <= maxDim) return width to height
    val scale = maxDim.toDouble() / longSide
    return max(1, (width * scale).toInt()) to max(1, (height * scale).toInt())
  }

  fun prepareForDetector(context: Context, uri: Uri, maxDim: Int, jpegQuality: Int): DetectorImage {
    val probe = probe(context, uri)
    // Resample in stored orientation (cheaper than rotating the full-size image first), then
    // orient. The passes run in PIL's upright order (see decodeStoredRgb), so this is exactly
    // PIL's exif_transpose + resize. The cap is computed from the size actually decoded, like the
    // server (after PIL's draft, ceil(w / s) x ceil(h / s), the same as libjpeg's scaled decode
    // behind inSampleSize).
    var storedTarget = 0 to 0
    var image = decodeStoredRgb(
      context, uri, detectorSampleSize(probe, maxDim), verticalFirst = probe.swapsAxes
    ) { decodedW, decodedH ->
      storedTarget = if (probe.swapsAxes) {
        serverCapSize(decodedH, decodedW, maxDim).let { (w, h) -> h to w }
      } else {
        serverCapSize(decodedW, decodedH, maxDim)
      }
      storedTarget
    }
    // The first Lanczos pass already ran while decoding; resizeLanczos only runs the other axis
    // here (it skips an axis whose size already matches, like PIL).
    if (image.width != storedTarget.first || image.height != storedTarget.second) {
      image = resizeLanczos(image, storedTarget.first, storedTarget.second)
    }
    image = applyOrientation(image, probe.orientation)
    if (jpegQuality in 1..100) {
      image = jpegRoundTrip(image, jpegQuality)
    }
    return DetectorImage(image, probe)
  }

  /**
   * ultralytics `LetterBox(new_shape=(targetHeight, targetWidth), auto, stride)` geometry for a
   * [width] x [height] image (ultralytics 8.4 data/augment.py), with Python's round-half-even:
   *
   *     r = min(H / h, W / w)                       (scaleup=True)
   *     new_unpad = (round(w * r), round(h * r))
   *     dw, dh = W - new_unpad[0], H - new_unpad[1]
   *     if auto: dw, dh = dw % stride, dh % stride  (minimum rectangle)
   *     dw /= 2; dh /= 2
   *     top, bottom = round(dh - 0.1), round(dh + 0.1); left, right likewise
   *
   * The predictor of a .pt model (what app.py runs) uses `auto=True, stride=32` with
   * new_shape = (imgsz, imgsz): the long side becomes imgsz and the short side is padded only to
   * the next multiple of 32. `auto=false` is the classic centred letterbox to exactly H x W.
   */
  fun planLetterbox(width: Int, height: Int, targetHeight: Int, targetWidth: Int, auto: Boolean, stride: Int): LetterboxPlan {
    require(width > 0 && height > 0) { "empty image" }
    require(targetWidth > 0 && targetHeight > 0 && stride > 0) { "invalid letterbox target" }
    val r = min(targetHeight.toDouble() / height, targetWidth.toDouble() / width)
    // Python round() is round-half-even; Math.rint matches it. ultralytics would hand cv2 a 0-pixel
    // size for absurd aspect ratios (the server then errors); keep >= 1 so the device stays sane.
    val newW = max(1, Math.rint(width * r).toInt())
    val newH = max(1, Math.rint(height * r).toInt())
    var dw = targetWidth - newW
    var dh = targetHeight - newH
    if (auto) {
      dw = Math.floorMod(dw, stride)
      dh = Math.floorMod(dh, stride)
    }
    val left = Math.rint(dw / 2.0 - 0.1).toInt()
    val right = Math.rint(dw / 2.0 + 0.1).toInt()
    val top = Math.rint(dh / 2.0 - 0.1).toInt()
    val bottom = Math.rint(dh / 2.0 + 0.1).toInt()
    return LetterboxPlan(newW + left + right, newH + top + bottom, newW, newH, left, top, r)
  }

  /**
   * Writes the letterboxed image into [out] (NHWC float32, RGB, 0..1, size x size x 3) and returns
   * the geometry relative to [image]. (Legacy square path: `LetterBox(auto=False)`.)
   */
  fun letterboxInto(image: RgbImage, size: Int, out: ByteBuffer): LetterboxGeometry {
    val plan = planLetterbox(image.width, image.height, size, size, auto = false, stride = 32)
    letterboxInto(image, plan, out)
    return LetterboxGeometry(plan.ratio, plan.padLeft, plan.padTop)
  }

  /**
   * Resizes [image] with `cv2.resize(INTER_LINEAR)` to the plan's resized size (skipped when the
   * size already matches, like ultralytics) and writes the padded canvas into [out]
   * (NHWC float32 RGB 0..1, inputHeight x inputWidth x 3, pad value 114).
   */
  fun letterboxInto(image: RgbImage, plan: LetterboxPlan, out: ByteBuffer) {
    val newW = plan.resizedWidth
    val newH = plan.resizedHeight
    val outW = plan.inputWidth
    val outH = plan.inputHeight
    val top = plan.padTop
    val left = plan.padLeft
    require(out.capacity() >= outW * outH * 3 * 4) { "letterbox buffer too small" }

    val resized = if (newW == image.width && newH == image.height) image else resizeBilinearCv(image, newW, newH)

    out.order(ByteOrder.nativeOrder())
    out.rewind()
    val floats = out.asFloatBuffer()
    val pad = PAD_VALUE / 255f
    val row = FloatArray(outW * 3)
    for (y in 0 until outH) {
      val sy = y - top
      if (sy < 0 || sy >= newH) {
        row.fill(pad)
      } else {
        var o = 0
        val base = sy * newW
        for (x in 0 until outW) {
          val sx = x - left
          if (sx < 0 || sx >= newW) {
            row[o] = pad
            row[o + 1] = pad
            row[o + 2] = pad
          } else {
            val p = resized.pixels[base + sx]
            row[o] = ((p shr 16) and 0xFF) / 255f
            row[o + 1] = ((p shr 8) and 0xFF) / 255f
            row[o + 2] = (p and 0xFF) / 255f
          }
          o += 3
        }
      }
      floats.put(row)
    }
    out.rewind()
  }

  // ---------------------------------------------------------------------------------------------
  // OCR input
  // ---------------------------------------------------------------------------------------------

  /**
   * Upright, opaque ARGB_8888 bitmap for text recognition. JPEGs are DCT-subsampled while the
   * longest side stays >= [minLongSide] (the server OCRs at most 2400 px). Caller recycles it.
   */
  fun decodeUprightBitmap(context: Context, uri: Uri, minLongSide: Int): Pair<Bitmap, ImageProbe> {
    val probe = probe(context, uri)
    var bitmap = decodeBitmap(context, uri, sampleSizeFor(probe, minLongSide), premultiplied = true)
    try {
      if (bitmap.hasAlpha()) {
        val opaque = Bitmap.createBitmap(bitmap.width, bitmap.height, Bitmap.Config.ARGB_8888)
        Canvas(opaque).apply {
          drawColor(Color.WHITE)
          drawBitmap(bitmap, 0f, 0f, null)
        }
        bitmap.recycle()
        bitmap = opaque
      }
      if (probe.orientation != ExifInterface.ORIENTATION_NORMAL) {
        val rotated = Bitmap.createBitmap(bitmap, 0, 0, bitmap.width, bitmap.height, exifMatrix(probe.orientation), true)
        if (rotated !== bitmap) {
          bitmap.recycle()
          bitmap = rotated
        }
      }
      return bitmap to probe
    } catch (e: Throwable) {
      bitmap.recycle()
      throw e
    }
  }

  /** Matrix that turns a stored image into its upright form (same table as Glide/AndroidX). */
  private fun exifMatrix(orientation: Int): Matrix =
    Matrix().apply {
      when (orientation) {
        ExifInterface.ORIENTATION_FLIP_HORIZONTAL -> setScale(-1f, 1f)
        ExifInterface.ORIENTATION_ROTATE_180 -> setRotate(180f)
        ExifInterface.ORIENTATION_FLIP_VERTICAL -> setScale(1f, -1f)
        ExifInterface.ORIENTATION_TRANSPOSE -> {
          setRotate(90f)
          postScale(-1f, 1f)
        }
        ExifInterface.ORIENTATION_ROTATE_90 -> setRotate(90f)
        ExifInterface.ORIENTATION_TRANSVERSE -> {
          setRotate(-90f)
          postScale(-1f, 1f)
        }
        ExifInterface.ORIENTATION_ROTATE_270 -> setRotate(-90f)
      }
    }

  // ---------------------------------------------------------------------------------------------
  // Pixel operations
  // ---------------------------------------------------------------------------------------------

  /** PIL `ImageOps.exif_transpose` on packed pixels. */
  fun applyOrientation(image: RgbImage, orientation: Int): RgbImage {
    if (orientation <= 1 || orientation > 8) return image
    val w = image.width
    val h = image.height
    val src = image.pixels
    val swaps = orientation >= 5
    val ow = if (swaps) h else w
    val oh = if (swaps) w else h
    val dst = IntArray(ow * oh)
    for (oy in 0 until oh) {
      for (ox in 0 until ow) {
        val sx: Int
        val sy: Int
        when (orientation) {
          2 -> { sx = w - 1 - ox; sy = oy }              // mirror horizontal
          3 -> { sx = w - 1 - ox; sy = h - 1 - oy }      // rotate 180
          4 -> { sx = ox; sy = h - 1 - oy }              // mirror vertical
          5 -> { sx = oy; sy = ox }                      // transpose
          6 -> { sx = oy; sy = h - 1 - ox }              // rotate 90 clockwise
          7 -> { sx = w - 1 - oy; sy = h - 1 - ox }      // transverse
          else -> { sx = w - 1 - oy; sy = ox }           // 8: rotate 90 counter-clockwise
        }
        dst[oy * ow + ox] = src[sy * w + sx]
      }
    }
    return RgbImage(ow, oh, dst)
  }

  /** Encodes as JPEG at [quality] and decodes again (libjpeg-turbo, 4:2:0 like PIL's default). */
  private fun jpegRoundTrip(image: RgbImage, quality: Int): RgbImage {
    val encoded = rgbToBitmap(image)
    val bytes = try {
      ByteArrayOutputStream(max(1024, image.width * image.height / 4)).also { stream ->
        if (!encoded.compress(Bitmap.CompressFormat.JPEG, quality, stream)) {
          throw OndeviceAiException(ErrorCodes.IMAGE_DECODE, "JPEG re-encoding failed.")
        }
      }.toByteArray()
    } finally {
      encoded.recycle()
    }
    val options = BitmapFactory.Options().apply { inPreferredConfig = Bitmap.Config.ARGB_8888 }
    val decoded = BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options)
      ?: throw OndeviceAiException(ErrorCodes.IMAGE_DECODE, "JPEG re-decoding failed.")
    try {
      return bitmapToRgb(decoded, flattenAlpha = false)
    } finally {
      decoded.recycle()
    }
  }

  private fun lanczos(x: Double): Double {
    if (x <= -3.0 || x >= 3.0) return 0.0
    return sinc(x) * sinc(x / 3.0)
  }

  private fun sinc(x: Double): Double {
    if (x == 0.0) return 1.0
    val px = PI * x
    return sin(px) / px
  }

  /** Per-output-pixel filter windows for one axis (PIL `precompute_coeffs`, 22-bit fixed point). */
  private class Coefficients(val start: IntArray, val count: IntArray, val weights: IntArray, val stride: Int)

  private const val PRECISION_BITS = 32 - 8 - 2

  private fun lanczosCoefficients(inSize: Int, outSize: Int): Coefficients {
    val scale = inSize.toDouble() / outSize
    val filterScale = max(scale, 1.0)
    val support = 3.0 * filterScale
    val stride = kotlin.math.ceil(support).toInt() * 2 + 1
    val start = IntArray(outSize)
    val count = IntArray(outSize)
    val weights = IntArray(outSize * stride)
    val tmp = DoubleArray(stride)
    val inverse = 1.0 / filterScale
    for (xx in 0 until outSize) {
      val center = (xx + 0.5) * scale
      var xmin = (center - support + 0.5).toInt()
      if (xmin < 0) xmin = 0
      var xmax = (center + support + 0.5).toInt()
      if (xmax > inSize) xmax = inSize
      xmax -= xmin
      var total = 0.0
      for (x in 0 until xmax) {
        val w = lanczos((x + xmin - center + 0.5) * inverse)
        tmp[x] = w
        total += w
      }
      for (x in 0 until xmax) {
        val w = if (total != 0.0) tmp[x] / total else 0.0
        // PIL: (int)(w * (1 << PRECISION_BITS) + (w < 0 ? -0.5 : 0.5))
        weights[xx * stride + x] = (w * (1 shl PRECISION_BITS) + (if (w < 0) -0.5 else 0.5)).toInt()
      }
      start[xx] = xmin
      count[xx] = xmax
    }
    return Coefficients(start, count, weights, stride)
  }

  private fun clip8(value: Int): Int {
    val v = value shr PRECISION_BITS
    return if (v < 0) 0 else if (v > 255) 255 else v
  }

  /** PIL's horizontal Lanczos pass for one row: src[srcOffset..] -> dst[dstOffset until +outW]. */
  private fun lanczosRow(src: IntArray, srcOffset: Int, c: Coefficients, outW: Int, dst: IntArray, dstOffset: Int) {
    val half = 1 shl (PRECISION_BITS - 1)
    for (x in 0 until outW) {
      var sr = half
      var sg = half
      var sb = half
      val base = srcOffset + c.start[x]
      val n = c.count[x]
      val k = x * c.stride
      for (i in 0 until n) {
        val p = src[base + i]
        val wgt = c.weights[k + i]
        sr += ((p shr 16) and 0xFF) * wgt
        sg += ((p shr 8) and 0xFF) * wgt
        sb += (p and 0xFF) * wgt
      }
      dst[dstOffset + x] = (clip8(sr) shl 16) or (clip8(sg) shl 8) or clip8(sb)
    }
  }

  /**
   * PIL `Image.resize(size, Image.LANCZOS)`: horizontal pass then vertical pass, each rounding to
   * 8 bits, with the same coefficient formula and fixed-point arithmetic.
   */
  fun resizeLanczos(image: RgbImage, outW: Int, outH: Int): RgbImage {
    var current = image
    if (outW != current.width) {
      val c = lanczosCoefficients(current.width, outW)
      val src = current.pixels
      val inW = current.width
      val h = current.height
      val dst = IntArray(outW * h)
      for (y in 0 until h) {
        lanczosRow(src, y * inW, c, outW, dst, y * outW)
      }
      current = RgbImage(outW, h, dst)
    }
    if (outH != current.height) {
      val src = current.pixels
      val w = current.width
      current = lanczosVertical(w, current.height, outH) { y, dst, offset ->
        System.arraycopy(src, y * w, dst, offset, w)
      }
    }
    return current
  }

  /**
   * [resizeLanczos] with the passes swapped (vertical, then horizontal): what PIL's resize of the
   * transposed image does, seen in this image's orientation. (internal for tests; production
   * streams the same passes through decodeStoredRgb.)
   */
  internal fun resizeLanczosVerticalFirst(image: RgbImage, outW: Int, outH: Int): RgbImage {
    var current = image
    if (outH != current.height) {
      val src = current.pixels
      val w = current.width
      current = lanczosVertical(w, current.height, outH) { y, dst, offset ->
        System.arraycopy(src, y * w, dst, offset, w)
      }
    }
    return resizeLanczos(current, outW, current.height)
  }

  /**
   * PIL's vertical Lanczos pass (`ResampleVertical_8bpc`), fetching each source row once, in
   * order, through [readRow] (row y -> packed RGB at dst[offset until offset + width]). Only a
   * ring of max-window rows is kept, so the source can stay in native memory.
   */
  private inline fun lanczosVertical(
    width: Int,
    inH: Int,
    outH: Int,
    readRow: (y: Int, dst: IntArray, offset: Int) -> Unit
  ): RgbImage {
    val c = lanczosCoefficients(inH, outH)
    var window = 1
    for (y in 0 until outH) window = max(window, c.count[y])
    // Source row r lives in slot r % window. Window ends never decrease, and every window fits in
    // `window` rows, so the rows an output row needs are always still in the ring.
    val ring = IntArray(window * width)
    var nextRow = 0
    val dst = IntArray(width * outH)
    val half = 1 shl (PRECISION_BITS - 1)
    for (y in 0 until outH) {
      val ymin = c.start[y]
      val n = c.count[y]
      while (nextRow < ymin + n) {
        readRow(nextRow, ring, (nextRow % window) * width)
        nextRow++
      }
      val k = y * c.stride
      val rowOut = y * width
      for (x in 0 until width) {
        var sr = half
        var sg = half
        var sb = half
        var slot = ymin % window
        for (i in 0 until n) {
          val p = ring[slot * width + x]
          val wgt = c.weights[k + i]
          sr += ((p shr 16) and 0xFF) * wgt
          sg += ((p shr 8) and 0xFF) * wgt
          sb += (p and 0xFF) * wgt
          if (++slot == window) slot = 0
        }
        dst[rowOut + x] = (clip8(sr) shl 16) or (clip8(sg) shl 8) or clip8(sb)
      }
    }
    return RgbImage(width, outH, dst)
  }

  /** Bilinear axis table in OpenCV's form: source index + 11-bit fixed-point weights. */
  private class LinearAxis(val index0: IntArray, val index1: IntArray, val weight0: IntArray, val weight1: IntArray)

  private const val RESIZE_COEF_BITS = 11
  private const val RESIZE_COEF_SCALE = 1 shl RESIZE_COEF_BITS

  /**
   * [clampWeights] = true is cv::resize's X axis (an out-of-range source position snaps to the edge
   * pixel with weights 1/0). The Y axis is NOT clamped there: the weights keep the unclamped
   * fraction and only the row indices are clamped (resizeGeneric_ fetches rows with clip()), so
   * the first/last output rows blend the edge row with itself, e.g. 256/1792 for 360 -> 480, which
   * rounds differently in the fixed-point vertical pass.
   */
  private fun linearAxis(inSize: Int, outSize: Int, clampWeights: Boolean = true): LinearAxis {
    val scale = inSize.toDouble() / outSize
    val i0 = IntArray(outSize)
    val i1 = IntArray(outSize)
    val w0 = IntArray(outSize)
    val w1 = IntArray(outSize)
    for (d in 0 until outSize) {
      // cv::resize: fx = (float)((dx + 0.5) * scale_x - 0.5); sx = floor(fx); fx -= sx.
      var f = ((d + 0.5) * scale - 0.5).toFloat()
      var s = floor(f).toInt()
      f -= s
      if (!clampWeights) {
        i0[d] = s.coerceIn(0, inSize - 1)
        i1[d] = (s + 1).coerceIn(0, inSize - 1)
        w0[d] = Math.rint(((1f - f) * RESIZE_COEF_SCALE).toDouble()).toInt()
        w1[d] = Math.rint((f * RESIZE_COEF_SCALE).toDouble()).toInt()
        continue
      }
      if (s < 0) {
        f = 0f
        s = 0
      }
      if (s >= inSize - 1) {
        f = 0f
        s = inSize - 1
      }
      i0[d] = s
      i1[d] = min(s + 1, inSize - 1)
      w0[d] = Math.rint(((1f - f) * RESIZE_COEF_SCALE).toDouble()).toInt()
      w1[d] = Math.rint((f * RESIZE_COEF_SCALE).toDouble()).toInt()
    }
    return LinearAxis(i0, i1, w0, w1)
  }

  /**
   * `cv2.resize(..., interpolation=cv2.INTER_LINEAR)` for 8-bit images (half-pixel centres).
   *
   * The horizontal pass is exact integer math (11-bit weights). For the vertical pass OpenCV uses
   * a SIMD kernel (VResizeLinearVec_32s8u) for all but the last few values of each row:
   * `((((row0 >> 4) * b0) >> 16) + (((row1 >> 4) * b1) >> 16) + 2) >> 2`, which rounds slightly
   * differently from its scalar fallback; the SIMD form is used here for every pixel. With the
   * unclamped Y weights (see [linearAxis]) this is bit-identical to cv2 4.11 on x86-64 for every
   * upscale the detector path produces (RectLetterboxTest; 49 random sizes checked in Python).
   */
  fun resizeBilinearCv(image: RgbImage, outW: Int, outH: Int): RgbImage {
    val inW = image.width
    val src = image.pixels
    val ax = linearAxis(inW, outW)
    val ay = linearAxis(image.height, outH, clampWeights = false)
    val dst = IntArray(outW * outH)
    for (y in 0 until outH) {
      val row0 = ay.index0[y] * inW
      val row1 = ay.index1[y] * inW
      val b0 = ay.weight0[y]
      val b1 = ay.weight1[y]
      for (x in 0 until outW) {
        val x0 = ax.index0[x]
        val x1 = ax.index1[x]
        val a0 = ax.weight0[x]
        val a1 = ax.weight1[x]
        val p00 = src[row0 + x0]
        val p01 = src[row0 + x1]
        val p10 = src[row1 + x0]
        val p11 = src[row1 + x1]
        var packed = 0
        var bitShift = 16
        while (bitShift >= 0) {
          val h0 = ((p00 shr bitShift) and 0xFF) * a0 + ((p01 shr bitShift) and 0xFF) * a1
          val h1 = ((p10 shr bitShift) and 0xFF) * a0 + ((p11 shr bitShift) and 0xFF) * a1
          var v = ((((h0 shr 4) * b0) shr 16) + (((h1 shr 4) * b1) shr 16) + 2) shr 2
          if (v < 0) v = 0 else if (v > 255) v = 255
          packed = packed or (v shl bitShift)
          bitShift -= 8
        }
        dst[y * outW + x] = packed
      }
    }
    return RgbImage(outW, outH, dst)
  }
}
