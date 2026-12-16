package expo.modules.ondeviceai

import kotlin.math.PI
import kotlin.math.ceil
import kotlin.math.floor
import kotlin.math.sin
import kotlin.math.sqrt

/**
 * Band-limited sample-rate conversion (windowed-sinc interpolation, the method of resampy /
 * libsamplerate's sinc converters), standing in for librosa's default `soxr_hq` resampler.
 *
 * Filter design:
 * - ideal low-pass sinc with cutoff [CUTOFF] (as a fraction of the lower of the two sample
 *   rates), windowed by a Kaiser window (beta = [KAISER_BETA], about 86 dB stop-band attenuation)
 *   spanning +/-[HALF_WIDTH] samples of the lower rate;
 * - transition band ~0.458..0.500 of the lower rate, i.e. the pass-band is flat to ~91.5 % of the
 *   output Nyquist (7.3 kHz at 16 kHz) and aliasing is suppressed by >= 86 dB, comparable to soxr HQ;
 * - linear phase with zero delay: output sample n is centred on input time n * inRate / outRate,
 *   and the output length is ceil(n_in * outRate / inRate), matching `librosa.resample(fix=True)`;
 * - unity DC gain; samples outside the signal are treated as zeros.
 *
 * The filter is tabulated at [TABLE_DENSITY] points per zero crossing and linearly interpolated
 * (interpolation error < 1e-5), so arbitrary ratios (44.1 k -> 16 k etc.) need no rational
 * factorisation.
 */
internal object Resampler {
  private const val HALF_WIDTH = 64
  private const val TABLE_DENSITY = 512
  private const val CUTOFF = 0.958 // two-sided: 2 * 0.479 cycles per sample of the lower rate
  private const val KAISER_BETA = 8.6

  /** h(t) for t = i / TABLE_DENSITY, t in [0, HALF_WIDTH], plus one trailing zero. */
  private val table: FloatArray by lazy { buildTable() }

  private fun buildTable(): FloatArray {
    val n = HALF_WIDTH * TABLE_DENSITY
    val values = FloatArray(n + 2)
    val i0Beta = besselI0(KAISER_BETA)
    for (i in 0..n) {
      val t = i.toDouble() / TABLE_DENSITY
      val x = CUTOFF * t
      val sinc = if (x == 0.0) 1.0 else sin(PI * x) / (PI * x)
      val ratio = t / HALF_WIDTH
      val window = besselI0(KAISER_BETA * sqrt(maxOf(0.0, 1.0 - ratio * ratio))) / i0Beta
      values[i] = (CUTOFF * sinc * window).toFloat()
    }
    values[n + 1] = 0f
    return values
  }

  /** Zeroth-order modified Bessel function of the first kind (power series). */
  private fun besselI0(x: Double): Double {
    var sum = 1.0
    var term = 1.0
    val half = x / 2.0
    var k = 1
    while (k < 200) {
      term *= (half / k) * (half / k)
      sum += term
      if (term < sum * 1e-17) break
      k++
    }
    return sum
  }

  /**
   * Output samples per parallel chunk. Every output sample is computed independently, with the
   * same arithmetic in the same order whichever thread runs it, so splitting the output range
   * across threads gives bit-identical results (ResamplerParallelTest).
   */
  private const val PARALLEL_CHUNK = 8192

  /**
   * [resample] with the output range split across [threads] threads (the calling thread
   * included). Bit-identical to the single-threaded version for every input.
   */
  fun resample(input: FloatArray, inRate: Int, outRate: Int, threads: Int): FloatArray {
    if (inRate == outRate || input.isEmpty()) {
      return input
    }
    val outLength = outputLength(input.size, inRate, outRate)
    val workers = minOf(threads, (outLength + PARALLEL_CHUNK - 1) / PARALLEL_CHUNK)
    if (workers <= 1) {
      return resample(input, inRate, outRate)
    }
    val output = FloatArray(outLength)
    val next = java.util.concurrent.atomic.AtomicInteger(0)
    val failure = java.util.concurrent.atomic.AtomicReference<Throwable?>(null)
    val work = Runnable {
      try {
        while (true) {
          val start = next.getAndAdd(PARALLEL_CHUNK)
          if (start >= outLength || failure.get() != null) break
          resampleRange(input, inRate, outRate, output, start, minOf(outLength, start + PARALLEL_CHUNK))
        }
      } catch (t: Throwable) {
        failure.compareAndSet(null, t)
      }
    }
    val helpers = (1 until workers).map { i -> Thread(work, "OndeviceAi-resample-$i").apply { isDaemon = true; start() } }
    work.run()
    helpers.forEach { it.join() }
    failure.get()?.let { throw it }
    return output
  }

  private fun outputLength(inputSize: Int, inRate: Int, outRate: Int): Int =
    ceil(inputSize * (outRate.toDouble() / inRate)).toInt()

  fun resample(input: FloatArray, inRate: Int, outRate: Int): FloatArray {
    if (inRate == outRate || input.isEmpty()) {
      return input
    }
    val output = FloatArray(outputLength(input.size, inRate, outRate))
    resampleRange(input, inRate, outRate, output, 0, output.size)
    return output
  }

  /** Computes output samples [from, to) of the resampled signal into [output]. */
  private fun resampleRange(input: FloatArray, inRate: Int, outRate: Int, output: FloatArray, from: Int, to: Int) {
    val ratio = outRate.toDouble() / inRate
    val table = table
    // For downsampling the filter is stretched to the output rate's Nyquist.
    val scale = minOf(1.0, ratio)
    val reach = HALF_WIDTH / scale // filter half-width in input samples
    val step = scale * TABLE_DENSITY // table positions per input sample
    val tableEnd = HALF_WIDTH * TABLE_DENSITY
    val last = input.size - 1

    for (n in from until to) {
      // Exact centre time in input samples (integer arithmetic avoids drift on long signals).
      val t = (n.toLong() * inRate).toDouble() / outRate
      var k = ceil(t - reach).toInt()
      if (k < 0) k = 0
      var kEnd = floor(t + reach).toInt()
      if (kEnd > last) kEnd = last
      var acc = 0.0
      while (k <= kEnd) {
        var pos = (t - k) * step
        if (pos < 0) pos = -pos
        val i = pos.toInt()
        if (i < tableEnd) {
          val frac = (pos - i).toFloat()
          val h = table[i] + frac * (table[i + 1] - table[i])
          acc += input[k] * h
        }
        k++
      }
      output[n] = (acc * scale).toFloat()
    }
  }
}
