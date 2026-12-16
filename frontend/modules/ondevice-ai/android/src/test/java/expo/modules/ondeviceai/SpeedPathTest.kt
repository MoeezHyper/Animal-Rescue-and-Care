package expo.modules.ondeviceai

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import java.io.ByteArrayInputStream
import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import java.util.zip.GZIPInputStream
import kotlin.random.Random

/**
 * The speed paths must not change a single bit of what the models see:
 * - a detector image prepared once and shared (gate + feature model, or a re-scan) letterboxes to
 *   exactly the bytes of a separately prepared one, from any thread;
 * - the multi-threaded resampler equals the single-threaded one bit for bit;
 * - runModelBatch() packing hands each item the bytes a separate runModel() call gets and returns
 *   exactly its outputs;
 * plus the single-flight cache, file stamps and the compute gate they rely on.
 */
class SpeedPathTest {
  private fun resource(path: String): ByteArray =
    requireNotNull(javaClass.classLoader?.getResourceAsStream(path)) { "missing fixture $path" }.use { it.readBytes() }

  /** Fixture RGB image (same format as ParityTest / RectLetterboxTest). A fresh copy per call. */
  private fun rgb(path: String): RgbImage {
    val bytes = GZIPInputStream(ByteArrayInputStream(resource(path))).use { it.readBytes() }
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

  private fun letterboxBytes(image: RgbImage, plan: LetterboxPlan): ByteArray {
    val buffer = ByteBuffer.allocateDirect(plan.inputWidth * plan.inputHeight * 3 * 4).order(ByteOrder.nativeOrder())
    ImagePipeline.letterboxInto(image, plan, buffer)
    val out = ByteArray(buffer.capacity())
    buffer.rewind()
    buffer.get(out)
    return out
  }

  /** The plans of one scan: cat/dog gate (640 rect), dog eye / breed (640 rect), cat eye (768 rect), legacy square. */
  private fun plansFor(image: RgbImage): List<LetterboxPlan> = listOf(
    ImagePipeline.planLetterbox(image.width, image.height, 640, 640, auto = true, stride = 32),
    ImagePipeline.planLetterbox(image.width, image.height, 768, 768, auto = true, stride = 32),
    ImagePipeline.planLetterbox(image.width, image.height, 640, 640, auto = false, stride = 32)
  )

  @Test
  fun sharedPreparedImageLetterboxesToTheSameBytesAsSeparateDecodes() {
    val fixtures = listOf("parity/photo_480x360.rgb.gz", "rect/src_427x640.rgb.gz", "rect/src_211x158.rgb.gz", "rect/src_97x173.rgb.gz")
    val cache = SingleFlightCache<PreparedImageKey, ImagePipeline.DetectorImage>(2)
    val pool = Executors.newFixedThreadPool(4)
    try {
      for ((n, fixture) in fixtures.withIndex()) {
        val key = PreparedImageKey(FileStamp("/cache/$n.jpg", 1000L + n, 1L), 640, 90)
        val start = CountDownLatch(1)
        // Gate and feature model of one scan ask for the image at the same time, twice each.
        val jobs = (0 until 8).map { i ->
          pool.submit<Pair<Int, ByteArray>> {
            start.await()
            val shared = cache.get(key) { ImagePipeline.DetectorImage(rgb(fixture), ImageProbe(1, 1, 1, "image/jpeg")) }
            val plan = plansFor(shared.image)[i % 3]
            (i % 3) to letterboxBytes(shared.image, plan)
          }
        }
        start.countDown()
        val results = jobs.map { it.get(60, TimeUnit.SECONDS) }
        assertEquals("$fixture: decoded once for the whole scan", n + 1, cache.computations)
        // Separate path: every model prepares its own image (what the module did before).
        for ((planIndex, bytes) in results) {
          val separate = rgb(fixture)
          val expected = letterboxBytes(separate, plansFor(separate)[planIndex])
          assertArrayEquals("$fixture plan $planIndex: shared == separate", expected, bytes)
        }
        // Letterboxing never modifies the shared image.
        val shared = cache.get(key) { error("must be cached") }
        assertArrayEquals("$fixture: shared pixels untouched", rgb(fixture).pixels, shared.image.pixels)
      }
    } finally {
      pool.shutdownNow()
    }
  }

  @Test
  fun singleFlightCacheComputesOnceAndDoesNotCacheFailures() {
    val cache = SingleFlightCache<String, Any>(2)
    val pool = Executors.newFixedThreadPool(8)
    try {
      val calls = AtomicInteger()
      val start = CountDownLatch(1)
      val jobs = (0 until 16).map {
        pool.submit<Any> {
          start.await()
          cache.get("a") {
            calls.incrementAndGet()
            Thread.sleep(50)
            Any()
          }
        }
      }
      start.countDown()
      val values = jobs.map { it.get(30, TimeUnit.SECONDS) }
      assertEquals(1, calls.get())
      values.forEach { assertSame(values[0], it) }

      // A failure reaches every waiter of that attempt and is not cached.
      var attempts = 0
      repeat(2) {
        try {
          cache.get("bad") {
            attempts++
            throw OndeviceAiException(ErrorCodes.IMAGE_DECODE, "corrupt")
          }
          fail("expected an exception")
        } catch (e: OndeviceAiException) {
          assertEquals(ErrorCodes.IMAGE_DECODE, e.code)
        }
      }
      assertEquals(2, attempts)
      assertEquals("ok", cache.get("bad") { "ok" })

      // LRU: capacity 2.
      cache.clear()
      cache.get("x") { 1 }
      cache.get("y") { 2 }
      cache.get("x") { error("x is cached") }
      cache.get("z") { 3 } // evicts y (least recently used)
      assertEquals(2, cache.size())
      assertEquals(20, cache.get("y") { 20 })
    } finally {
      pool.shutdownNow()
    }
  }

  @Test
  fun preparedImageKeysSeparateFilesVersionsAndOptions() {
    val stamp = FileStamp("/a.jpg", 10, 5)
    assertEquals(PreparedImageKey(stamp, 640, 90), PreparedImageKey(FileStamp("/a.jpg", 10, 5), 640, 90))
    assertNotEquals(PreparedImageKey(stamp, 640, 90), PreparedImageKey(FileStamp("/a.jpg", 11, 5), 640, 90))
    assertNotEquals(PreparedImageKey(stamp, 640, 90), PreparedImageKey(FileStamp("/a.jpg", 10, 6), 640, 90))
    assertNotEquals(PreparedImageKey(stamp, 640, 90), PreparedImageKey(FileStamp("/b.jpg", 10, 5), 640, 90))
    assertNotEquals(PreparedImageKey(stamp, 640, 90), PreparedImageKey(stamp, 0, 90))
    assertNotEquals(PreparedImageKey(stamp, 640, 90), PreparedImageKey(stamp, 640, 0))
  }

  @Test
  fun fileStampFollowsTheFileContent() {
    val dir = File(System.getProperty("java.io.tmpdir"), "ondevice-stamp-${System.nanoTime()}").apply { mkdirs() }
    try {
      val file = File(dir, "photo.jpg")
      assertNull("missing file", FileStamp.of(file))
      assertNull("directory", FileStamp.of(dir))
      assertNull("no file", FileStamp.of(null))
      file.writeBytes(ByteArray(100))
      file.setLastModified(1_700_000_000_000L)
      val first = FileStamp.of(file)!!
      assertEquals("100:1700000000000", first.toString())
      file.writeBytes(ByteArray(101))
      file.setLastModified(1_700_000_000_000L)
      assertNotEquals("size changed", first, FileStamp.of(file))
      file.writeBytes(ByteArray(100))
      file.setLastModified(1_700_000_001_000L)
      assertNotEquals("rewritten later", first, FileStamp.of(file))
    } finally {
      dir.deleteRecursively()
    }
  }

  private fun bits(values: FloatArray): IntArray = IntArray(values.size) { java.lang.Float.floatToRawIntBits(values[it]) }

  @Test
  fun parallelResamplerIsBitIdentical() {
    val random = Random(7)
    val rates = intArrayOf(8000, 11025, 22050, 32000, 44100, 48000, 96000)
    val lengths = intArrayOf(1, 2, 100, 8191, 8193, 30_000, 150_000)
    var cases = 0
    for (rate in rates) {
      for (length in lengths) {
        val input = FloatArray(length) { (random.nextFloat() * 2f - 1f) * if (it % 97 == 0) 1f else 0.3f }
        val serial = Resampler.resample(input, rate, 16000)
        for (threads in intArrayOf(1, 2, 3, 4, 8)) {
          val parallel = Resampler.resample(input, rate, 16000, threads)
          assertArrayEquals("rate $rate length $length threads $threads", bits(serial), bits(parallel))
          cases++
        }
      }
    }
    // The recorded parity inputs too (librosa/soxr fixtures).
    for (rate in intArrayOf(8000, 22050, 44100, 48000)) {
      val buffer = ByteBuffer.wrap(resource("parity/resample_in_$rate.f32")).order(ByteOrder.LITTLE_ENDIAN).asFloatBuffer()
      val input = FloatArray(buffer.remaining()).also { buffer.get(it) }
      assertArrayEquals("fixture $rate", bits(Resampler.resample(input, rate, 16000)), bits(Resampler.resample(input, rate, 16000, 4)))
      cases++
    }
    assertTrue(cases > 200)
  }

  @Test
  fun parallelResamplerTiming() {
    // Not an assertion on speed (CI machines vary): prints serial vs 4 threads for 10 s of 44.1 kHz.
    val input = FloatArray(441_000) { (Random(it).nextFloat() * 2f - 1f) * 0.5f }
    repeat(2) { Resampler.resample(input, 44100, 16000); Resampler.resample(input, 44100, 16000, 4) } // JIT warm-up
    val t0 = System.nanoTime()
    val serial = Resampler.resample(input, 44100, 16000)
    val t1 = System.nanoTime()
    val parallel = Resampler.resample(input, 44100, 16000, 4)
    val t2 = System.nanoTime()
    println("RESAMPLE_TIMING 10s@44.1k->16k serial=%.1f ms threads4=%.1f ms".format((t1 - t0) / 1e6, (t2 - t1) / 1e6))
    assertArrayEquals(bits(serial), bits(parallel))
  }

  /** A deterministic stand-in for an interpreter: two outputs computed from the input bytes. */
  private fun fakeModel(input: ByteBuffer): List<TensorOutput> {
    val floats = input.duplicate().order(ByteOrder.nativeOrder()).asFloatBuffer()
    val values = FloatArray(floats.remaining()).also { floats.get(it) }
    val a = ByteBuffer.allocateDirect(3 * 4).order(ByteOrder.nativeOrder())
    a.putFloat(values.sum()).putFloat(values.maxOrNull() ?: 0f).putFloat(values.first())
    val b = ByteBuffer.allocateDirect(values.size * 4).order(ByteOrder.nativeOrder())
    values.forEach { b.putFloat(it * 0.5f + 1f) }
    a.rewind()
    b.rewind()
    return listOf(TensorOutput(a, intArrayOf(1, 3)), TensorOutput(b, intArrayOf(1, values.size)))
  }

  @Test
  fun batchPackingEqualsSeparateCalls() {
    val random = Random(3)
    val itemFloats = 15600
    val count = 7
    val all = FloatArray(itemFloats * count) { random.nextFloat() - 0.5f }
    val bytes = ByteBuffer.allocate(all.size * 4).order(ByteOrder.nativeOrder()).also { it.asFloatBuffer().put(all) }.array()
    val seen = mutableListOf<ByteArray>()
    val packed = BatchPacking.run(bytes, count, itemFloats * 4) { item ->
      val copy = ByteArray(item.remaining())
      item.duplicate().get(copy)
      seen += copy
      fakeModel(item)
    }
    assertEquals(count, seen.size)
    assertEquals(2, packed.data.size)
    assertArrayEquals(intArrayOf(1, 3), packed.shapes[0])
    assertArrayEquals(intArrayOf(1, itemFloats), packed.shapes[1])
    for (i in 0 until count) {
      // Each item got exactly the bytes a separate runModel() call would have.
      val single = ByteBuffer.allocateDirect(itemFloats * 4).order(ByteOrder.nativeOrder())
      single.put(bytes, i * itemFloats * 4, itemFloats * 4)
      single.rewind()
      val singleBytes = ByteArray(itemFloats * 4).also { single.duplicate().get(it) }
      assertArrayEquals("item $i input", singleBytes, seen[i])
      // ...and its slice of every packed output equals that call's output.
      val expected = fakeModel(single)
      for (o in expected.indices) {
        val size = expected[o].data.capacity()
        val want = ByteArray(size).also { expected[o].data.duplicate().get(it) }
        val got = ByteArray(size)
        val view = packed.data[o].duplicate()
        view.position(i * size)
        view.get(got)
        assertArrayEquals("item $i output $o", want, got)
      }
    }
    try {
      BatchPacking.run(ByteArray(10), 3, 4) { fakeModel(it) }
      fail("size mismatch must throw")
    } catch (_: IllegalArgumentException) {
    }
  }

  @Test
  fun computeGateRunsOneJobAtATime() {
    val inside = AtomicInteger()
    val maxInside = AtomicInteger()
    val pool = Executors.newFixedThreadPool(6)
    try {
      val jobs = (0 until 24).map {
        pool.submit {
          ComputeGate.run {
            val now = inside.incrementAndGet()
            maxInside.accumulateAndGet(now) { a, b -> maxOf(a, b) }
            Thread.sleep(2)
            inside.decrementAndGet()
          }
        }
      }
      jobs.forEach { it.get(30, TimeUnit.SECONDS) }
      assertEquals(1, maxInside.get())
      // Re-entrant: a job may call another gated helper.
      assertEquals(5, ComputeGate.run { ComputeGate.run { 5 } })
    } finally {
      pool.shutdownNow()
    }
  }
}
