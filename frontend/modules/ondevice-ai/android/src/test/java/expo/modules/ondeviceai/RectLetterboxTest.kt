package expo.modules.ondeviceai

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.ByteArrayInputStream
import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.security.MessageDigest
import java.util.zip.GZIPInputStream
import kotlin.math.abs
import kotlin.math.roundToInt

/**
 * The server's RECT letterbox (ultralytics 8.4.41 `LetterBox(imgsz, auto=True, stride=32)`, what a
 * .pt model's predictor uses) and the multi-shape model view. Fixtures in src/test/resources/rect
 * come from ai-services/mobile_export/make_native_fixtures.py (ultralytics + cv2 4.11, and
 * yolo_shapes.single_signature_view for the flatbuffer patch).
 */
class RectLetterboxTest {
  private fun resource(name: String): ByteArray =
    requireNotNull(javaClass.classLoader?.getResourceAsStream("rect/$name")) { "missing fixture $name" }.use { it.readBytes() }

  private val manifest: JSONObject by lazy { JSONObject(String(resource("manifest.json"), Charsets.UTF_8)) }

  /** gzip of [int32 LE w, int32 LE h, RGB bytes as deltas from the left pixel]. */
  private fun rgb(name: String): RgbImage {
    val bytes = GZIPInputStream(ByteArrayInputStream(resource(name))).use { it.readBytes() }
    val header = ByteBuffer.wrap(bytes, 0, 8).order(ByteOrder.LITTLE_ENDIAN)
    val width = header.int
    val height = header.int
    val pixels = IntArray(width * height)
    for (y in 0 until height) {
      var r = 0
      var g = 0
      var b = 0
      for (x in 0 until width) {
        val o = 8 + (y * width + x) * 3
        r = (r + bytes[o]) and 0xFF
        g = (g + bytes[o + 1]) and 0xFF
        b = (b + bytes[o + 2]) and 0xFF
        pixels[y * width + x] = (r shl 16) or (g shl 8) or b
      }
    }
    return RgbImage(width, height, pixels)
  }

  @Test
  fun planMatchesUltralyticsLetterBox() {
    val plans = JSONArray(String(resource("plans.json"), Charsets.UTF_8))
    var checked = 0
    for (i in 0 until plans.length()) {
      val c = plans.getJSONObject(i)
      val w = c.getInt("w")
      val h = c.getInt("h")
      val plan = if (c.isNull("target")) {
        val imgsz = c.getInt("imgsz")
        ImagePipeline.planLetterbox(w, h, imgsz, imgsz, auto = true, stride = 32)
      } else {
        val t = c.getJSONArray("target")
        ImagePipeline.planLetterbox(w, h, t.getInt(0), t.getInt(1), auto = false, stride = 32)
      }
      val label = "${w}x$h -> ${c.opt("imgsz")} ${c.opt("target")}"
      assertEquals("H $label", c.getInt("H"), plan.inputHeight)
      assertEquals("W $label", c.getInt("W"), plan.inputWidth)
      assertEquals("newW $label", c.getInt("newW"), plan.resizedWidth)
      assertEquals("newH $label", c.getInt("newH"), plan.resizedHeight)
      assertEquals("left $label", c.getInt("left"), plan.padLeft)
      assertEquals("top $label", c.getInt("top"), plan.padTop)
      assertEquals("signature $label", "h${c.getInt("H")}_w${c.getInt("W")}", plan.signatureKey)
      if (c.isNull("target")) {
        // auto=True: long side = imgsz, short side a multiple of 32.
        assertTrue(label, plan.inputHeight % 32 == 0 && plan.inputWidth % 32 == 0)
        assertEquals(label, c.getInt("imgsz"), maxOf(plan.inputHeight, plan.inputWidth))
      }
      checked++
    }
    println("Letterbox plans: $checked cases match ultralytics")
    assertTrue(checked > 600)
  }

  @Test
  fun rectLetterboxPixelsMatchUltralytics() {
    val cases = manifest.getJSONArray("letterbox")
    for (i in 0 until cases.length()) {
      val case = cases.getJSONObject(i)
      val source = rgb(case.getString("src"))
      val imgsz = case.getInt("imgsz")
      val plan = ImagePipeline.planLetterbox(source.width, source.height, imgsz, imgsz, auto = true, stride = 32)
      assertEquals(case.getInt("H"), plan.inputHeight)
      assertEquals(case.getInt("W"), plan.inputWidth)
      val buffer = ByteBuffer.allocateDirect(plan.inputWidth * plan.inputHeight * 3 * 4)
      ImagePipeline.letterboxInto(source, plan, buffer)
      val floats = buffer.order(ByteOrder.nativeOrder()).asFloatBuffer()
      val expected = rgb(case.getString("file"))
      assertEquals(expected.width, plan.inputWidth)
      assertEquals(expected.height, plan.inputHeight)
      var max = 0
      var mismatched = 0
      for (p in expected.pixels.indices) {
        for ((c, shift) in intArrayOf(16, 8, 0).withIndex()) {
          val got = (floats.get(p * 3 + c) * 255f).roundToInt()
          val want = (expected.pixels[p] shr shift) and 0xFF
          val d = abs(got - want)
          if (d > 0) mismatched++
          if (d > max) max = d
        }
      }
      val pct = 100.0 * mismatched / (expected.pixels.size * 3)
      println("Rect letterbox ${source.width}x${source.height} -> ${plan.inputWidth}x${plan.inputHeight}: max |diff| = $max, ${"%.4f".format(pct)} % differ")
      // Bit-exact: same fixed-point arithmetic as cv2's INTER_LINEAR (incl. its unclamped Y weights).
      assertEquals("${case.getString("file")}: max diff $max ($pct % differ)", 0, max)
    }
  }

  @Test
  fun squareLegacyPathIsLetterBoxAutoFalse() {
    val source = rgb("src_211x158.rgb.gz")
    val plan = ImagePipeline.planLetterbox(source.width, source.height, 256, 256, auto = false, stride = 32)
    assertEquals(256, plan.inputWidth)
    assertEquals(256, plan.inputHeight)
    val a = ByteBuffer.allocateDirect(256 * 256 * 12)
    val b = ByteBuffer.allocateDirect(256 * 256 * 12)
    val geometry = ImagePipeline.letterboxInto(source, 256, a)
    ImagePipeline.letterboxInto(source, plan, b)
    assertEquals(plan.padLeft, geometry.padX)
    assertEquals(plan.padTop, geometry.padY)
    assertEquals(0, a.compareTo(b))
  }

  private fun sha256(buf: ByteBuffer): String {
    val md = MessageDigest.getInstance("SHA-256")
    val copy = buf.duplicate()
    copy.rewind()
    md.update(copy)
    return md.digest().joinToString("") { "%02x".format(it) }
  }

  @Test
  fun multiShapeViewMatchesPythonReference() {
    val multi = manifest.getJSONObject("multi")
    val bytes = resource(multi.getString("file"))
    val original = ByteBuffer.allocateDirect(bytes.size).put(bytes)
    original.rewind()
    assertEquals(multi.getString("sha256"), sha256(original))
    assertEquals(multi.getInt("subgraphs"), TfliteFlatbuffer.subgraphCount(original))
    val views = multi.getJSONObject("views")
    val signatures = TfliteFlatbuffer.signatures(original)
    assertEquals(views.keys().asSequence().toSet(), signatures.keys.toSet())
    for (key in signatures.keys) {
      val want = views.getJSONObject(key)
      assertEquals("subgraph of $key", want.getInt("subgraph"), signatures[key])
      val copy = ByteBuffer.allocateDirect(bytes.size).put(bytes)
      copy.rewind()
      TfliteFlatbuffer.selectSubgraph(copy, signatures.getValue(key))
      assertEquals("view bytes of $key", want.getString("sha256"), sha256(copy))
      assertEquals(1, TfliteFlatbuffer.subgraphCount(copy))
      assertTrue(TfliteFlatbuffer.signatures(copy).isEmpty())
    }
    assertEquals("original untouched", multi.getString("sha256"), sha256(original))
  }

  @Test
  fun privateMappingNeverWritesTheFile() {
    val multi = manifest.getJSONObject("multi")
    val bytes = resource(multi.getString("file"))
    val file = File.createTempFile("multi", ".tflite")
    try {
      file.writeBytes(bytes)
      val view = ModelRegistry.mapPrivate(file)
      val key = "h64_w32"
      TfliteFlatbuffer.selectSubgraph(view, TfliteFlatbuffer.signatures(view).getValue(key))
      assertEquals(multi.getJSONObject("views").getJSONObject(key).getString("sha256"), sha256(view))
      assertArrayEquals("model file must stay unchanged", bytes, file.readBytes())
    } finally {
      file.delete()
    }
  }

  @Test(expected = IllegalStateException::class)
  fun corruptHeaderIsRejected() {
    val junk = ByteBuffer.allocateDirect(64)
    junk.order(ByteOrder.LITTLE_ENDIAN).putInt(0, 1_000_000)
    TfliteFlatbuffer.signatures(junk)
  }
}
