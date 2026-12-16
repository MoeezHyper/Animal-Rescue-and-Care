package expo.modules.ondeviceai

import android.content.Context
import android.media.AudioFormat
import android.media.MediaCodec
import android.media.MediaExtractor
import android.media.MediaFormat
import android.net.Uri
import android.os.SystemClock
import java.io.BufferedInputStream
import java.io.EOFException
import java.io.InputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder

/** Decoded mono audio at [sampleRate]. */
internal class DecodedAudio(
  val samples: FloatArray,
  val sampleRate: Int,
  val sourceSampleRate: Int,
  val channels: Int
)

/**
 * Decodes an audio file to mono float32 in [-1, 1] at a target rate, mirroring
 * `librosa.load(path, sr=16000, mono=True, duration=MAX_AUDIO_SECONDS)`:
 * decode at the native rate -> keep the first `duration` seconds -> average the channels ->
 * band-limited resample ([Resampler]).
 *
 * - RIFF/WAVE files (PCM 8/16/24/32-bit, IEEE float 32/64, WAVE_FORMAT_EXTENSIBLE) are parsed
 *   directly, scaled like libsndfile (int16 / 32768 etc.).
 * - Everything else (AAC/M4A, MP3, Ogg Vorbis/Opus, WebM, 3GP/AMR, FLAC) goes through the
 *   platform MediaExtractor + MediaCodec. AAC encoder priming is trimmed exactly once, by the
 *   platform: MediaExtractor puts the MP4 edit list / iTunSMPB delay into the track format as
 *   `encoder-delay` / `encoder-padding`, and because that format is passed to `configure`, the
 *   codec layer (Codec2 / ACodec SkipCutBuffer) drops those samples. This matches ffmpeg on the
 *   server (edit list "skip 1024"): on the API 35 emulator the decoded fixture m4a files align
 *   with ffmpeg's output at lag 0, so no trimming must be added here.
 */
internal object AudioDecoder {
  private const val DECODE_ERROR =
    "Unsupported or corrupt audio file. Please upload a WAV, MP3, M4A, AAC, OGG or WEBM recording."
  private const val CODEC_TIMEOUT_US = 10_000L

  /** Output wait while there is still input to feed (keeps the codec's input queue full). */
  private const val FEED_POLL_US = 2_000L
  private const val MAX_DECODE_WALL_MS = 60_000L

  /** Consecutive empty output polls after end of input before giving up on an EOS flag (~2 s). */
  private const val MAX_IDLE_POLLS_AFTER_EOS = 200

  /**
   * [resampleThreads] > 1 splits the resampling over that many threads (bit-identical to one
   * thread); it then holds [ComputeGate] so it never competes with an inference for the cores.
   */
  fun decode(context: Context, uri: Uri, targetRate: Int, maxSeconds: Double, resampleThreads: Int = 1): DecodedAudio {
    val wav = withErrorCode(ErrorCodes.AUDIO_DECODE, "read audio") {
      UriUtils.openInputStream(context, uri).use { stream -> readWavIfPossible(stream, maxSeconds) }
    }
    val native = wav ?: decodeWithMediaCodec(context, uri, maxSeconds)
    if (native.samples.isEmpty()) {
      throw OndeviceAiException(ErrorCodes.AUDIO_DECODE, "Audio file is empty or unreadable.")
    }
    val resampled = withErrorCode(ErrorCodes.AUDIO_DECODE, "resample audio") {
      if (resampleThreads > 1 && native.sampleRate != targetRate) {
        ComputeGate.run { Resampler.resample(native.samples, native.sampleRate, targetRate, resampleThreads) }
      } else {
        Resampler.resample(native.samples, native.sampleRate, targetRate)
      }
    }
    return DecodedAudio(resampled, targetRate, native.sampleRate, native.channels)
  }

  /** Frame cap at the native rate: librosa.load(duration=...) reads `int(duration * sr_native)` frames. */
  private fun maxFrames(sampleRate: Int, maxSeconds: Double): Long =
    if (maxSeconds > 0) (maxSeconds * sampleRate).toLong() else Long.MAX_VALUE

  /** Growable float buffer for the downmixed signal. */
  private class MonoBuffer(initialCapacity: Int) {
    var data = FloatArray(maxOf(16, initialCapacity))
    var size = 0

    fun add(value: Float) {
      if (size == data.size) {
        data = data.copyOf(data.size * 2)
      }
      data[size++] = value
    }

    fun toArray(): FloatArray = data.copyOf(size)
  }

  // ---------------------------------------------------------------------------------------------
  // WAV
  // ---------------------------------------------------------------------------------------------

  private const val WAVE_FORMAT_PCM = 1
  private const val WAVE_FORMAT_IEEE_FLOAT = 3
  private const val WAVE_FORMAT_EXTENSIBLE = 0xFFFE

  /** Returns null when the stream is not a RIFF/WAVE file this parser handles. (internal for tests) */
  internal fun readWavIfPossible(raw: InputStream, maxSeconds: Double): DecodedAudio? {
    val input = BufferedInputStream(raw, 64 * 1024)
    val header = ByteArray(12)
    if (!readFully(input, header)) return null
    if (String(header, 0, 4, Charsets.US_ASCII) != "RIFF" || String(header, 8, 4, Charsets.US_ASCII) != "WAVE") {
      return null
    }

    var format = -1
    var channels = 0
    var sampleRate = 0
    var bitsPerSample = 0
    var blockAlign = 0
    val chunkHeader = ByteArray(8)
    while (readFully(input, chunkHeader)) {
      val id = String(chunkHeader, 0, 4, Charsets.US_ASCII)
      val size = ByteBuffer.wrap(chunkHeader, 4, 4).order(ByteOrder.LITTLE_ENDIAN).int.toLong() and 0xFFFFFFFFL
      when (id) {
        "fmt " -> {
          if (size < 16 || size > 1024) return null
          val fmt = ByteArray(size.toInt())
          if (!readFully(input, fmt) || fmt.size < 16) return null
          val b = ByteBuffer.wrap(fmt).order(ByteOrder.LITTLE_ENDIAN)
          format = b.getShort(0).toInt() and 0xFFFF
          channels = b.getShort(2).toInt() and 0xFFFF
          sampleRate = b.getInt(4)
          blockAlign = b.getShort(12).toInt() and 0xFFFF
          bitsPerSample = b.getShort(14).toInt() and 0xFFFF
          if (format == WAVE_FORMAT_EXTENSIBLE && fmt.size >= 26) {
            format = b.getShort(24).toInt() and 0xFFFF // first two bytes of the sub-format GUID
          }
          if (size % 2 == 1L) input.skip(1)
        }
        "data" -> {
          if (format != WAVE_FORMAT_PCM && format != WAVE_FORMAT_IEEE_FLOAT) return null
          if (channels <= 0 || sampleRate <= 0) return null
          val bytesPerSample = bitsPerSample / 8
          val validLayout = when (format) {
            WAVE_FORMAT_PCM -> bytesPerSample in 1..4
            else -> bytesPerSample == 4 || bytesPerSample == 8
          }
          if (!validLayout || bitsPerSample % 8 != 0 || blockAlign != bytesPerSample * channels) return null
          // size 0 / 0xFFFFFFFF = streaming writers that never patched the header: read to EOF.
          val declaredFrames = if (size == 0L || size == 0xFFFFFFFFL) Long.MAX_VALUE else size / blockAlign
          val frames = minOf(declaredFrames, maxFrames(sampleRate, maxSeconds))
          return readWavFrames(input, format, bytesPerSample, channels, sampleRate, frames)
        }
        else -> skipFully(input, size + (size and 1L)) // chunks are word aligned
      }
    }
    return null
  }

  private fun readWavFrames(
    input: InputStream,
    format: Int,
    bytesPerSample: Int,
    channels: Int,
    sampleRate: Int,
    frames: Long
  ): DecodedAudio {
    val frameBytes = bytesPerSample * channels
    val framesPerRead = 4096
    val chunk = ByteArray(framesPerRead * frameBytes)
    val out = MonoBuffer(if (frames == Long.MAX_VALUE) sampleRate * 10 else minOf(frames, 1L shl 26).toInt())
    var remaining = frames
    val inverseChannels = 1f / channels
    while (remaining > 0) {
      val want = minOf(remaining, framesPerRead.toLong()).toInt() * frameBytes
      val got = readUpTo(input, chunk, want)
      val whole = got / frameBytes
      if (whole == 0) break
      val buffer = ByteBuffer.wrap(chunk, 0, whole * frameBytes).order(ByteOrder.LITTLE_ENDIAN)
      for (f in 0 until whole) {
        var sum = 0f
        for (c in 0 until channels) {
          sum += readSample(buffer, format, bytesPerSample)
        }
        out.add(sum * inverseChannels)
      }
      remaining -= whole
      if (got < want) break
    }
    return DecodedAudio(out.toArray(), sampleRate, sampleRate, channels)
  }

  /** One sample as float, scaled like libsndfile's float reads. */
  private fun readSample(buffer: ByteBuffer, format: Int, bytesPerSample: Int): Float {
    if (format == WAVE_FORMAT_IEEE_FLOAT) {
      return if (bytesPerSample == 4) buffer.float else buffer.double.toFloat()
    }
    return when (bytesPerSample) {
      1 -> ((buffer.get().toInt() and 0xFF) - 128) / 128f // 8-bit WAV is unsigned
      2 -> buffer.short / 32768f
      3 -> {
        val b0 = buffer.get().toInt() and 0xFF
        val b1 = buffer.get().toInt() and 0xFF
        val b2 = buffer.get().toInt() // sign-extended top byte
        ((b2 shl 16) or (b1 shl 8) or b0) / 8388608f
      }
      else -> (buffer.int / 2147483648.0).toFloat()
    }
  }

  private fun readFully(input: InputStream, target: ByteArray): Boolean = readUpTo(input, target, target.size) == target.size

  private fun readUpTo(input: InputStream, target: ByteArray, length: Int): Int {
    var offset = 0
    while (offset < length) {
      val n = input.read(target, offset, length - offset)
      if (n < 0) break
      offset += n
    }
    return offset
  }

  private fun skipFully(input: InputStream, count: Long) {
    var left = count
    while (left > 0) {
      val skipped = input.skip(left)
      if (skipped <= 0) {
        if (input.read() < 0) throw EOFException("Truncated WAV chunk")
        left -= 1
      } else {
        left -= skipped
      }
    }
  }

  // ---------------------------------------------------------------------------------------------
  // MediaExtractor + MediaCodec
  // ---------------------------------------------------------------------------------------------

  private fun decodeWithMediaCodec(context: Context, uri: Uri, maxSeconds: Double): DecodedAudio {
    val extractor = MediaExtractor()
    var codec: MediaCodec? = null
    try {
      withErrorCode(ErrorCodes.AUDIO_DECODE, "open audio") {
        val file = UriUtils.localFile(uri)
        if (file != null) extractor.setDataSource(file.absolutePath) else extractor.setDataSource(context, uri, null)
      }
      val track = (0 until extractor.trackCount).firstOrNull { i ->
        extractor.getTrackFormat(i).getString(MediaFormat.KEY_MIME)?.startsWith("audio/") == true
      } ?: throw OndeviceAiException(ErrorCodes.AUDIO_DECODE, DECODE_ERROR)
      extractor.selectTrack(track)
      val inputFormat = extractor.getTrackFormat(track)
      val mime = inputFormat.getString(MediaFormat.KEY_MIME)!!

      codec = withErrorCode(ErrorCodes.AUDIO_DECODE, "create a decoder for $mime") {
        MediaCodec.createDecoderByType(mime).apply {
          configure(inputFormat, null, null, 0)
          start()
        }
      }

      var sampleRate = inputFormat.getIntegerOrNull(MediaFormat.KEY_SAMPLE_RATE) ?: 0
      var channels = inputFormat.getIntegerOrNull(MediaFormat.KEY_CHANNEL_COUNT) ?: 1
      var encoding = AudioFormat.ENCODING_PCM_16BIT
      var frameCap = if (sampleRate > 0) maxFrames(sampleRate, maxSeconds) else Long.MAX_VALUE
      val out = MonoBuffer(if (sampleRate > 0) sampleRate * 10 else 160_000)
      val info = MediaCodec.BufferInfo()
      var inputDone = false
      var outputDone = false
      var idlePolls = 0
      val started = SystemClock.elapsedRealtime()

      while (!outputDone) {
        if (SystemClock.elapsedRealtime() - started > MAX_DECODE_WALL_MS) {
          throw OndeviceAiException(ErrorCodes.AUDIO_DECODE, "Audio decoding timed out.")
        }
        // Keep every free input buffer filled (no waiting), so the codec always has work queued.
        // Feeding one access unit per loop and then waiting for its output made decoding
        // latency-bound: ~5 ms per AAC frame, i.e. ~1.2 s for a 5 s clip on the emulator.
        while (!inputDone) {
          val inIndex = codec.dequeueInputBuffer(0)
          if (inIndex < 0) break
          val buffer = codec.getInputBuffer(inIndex)!!
          val size = extractor.readSampleData(buffer, 0)
          if (size < 0) {
            codec.queueInputBuffer(inIndex, 0, 0, 0, MediaCodec.BUFFER_FLAG_END_OF_STREAM)
            inputDone = true
          } else {
            codec.queueInputBuffer(inIndex, 0, size, extractor.sampleTime, 0)
            extractor.advance()
          }
        }
        // While input is pending, wait only briefly for output so freed input buffers get refilled.
        val outIndex = codec.dequeueOutputBuffer(info, if (inputDone) CODEC_TIMEOUT_US else FEED_POLL_US)
        if (outIndex == MediaCodec.INFO_TRY_AGAIN_LATER && inputDone) {
          // Some decoders never flag EOS on their last buffer; stop once they go quiet.
          if (++idlePolls > MAX_IDLE_POLLS_AFTER_EOS) outputDone = true
        } else {
          idlePolls = 0
        }
        when {
          outIndex == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED -> {
            val format = codec.outputFormat
            format.getIntegerOrNull(MediaFormat.KEY_SAMPLE_RATE)?.let { sampleRate = it }
            format.getIntegerOrNull(MediaFormat.KEY_CHANNEL_COUNT)?.let { channels = it }
            format.getIntegerOrNull(MediaFormat.KEY_PCM_ENCODING)?.let { encoding = it }
            frameCap = maxFrames(sampleRate, maxSeconds)
          }
          outIndex >= 0 -> {
            if (info.size > 0) {
              val buffer = codec.getOutputBuffer(outIndex)!!
              buffer.position(info.offset)
              buffer.limit(info.offset + info.size)
              appendPcm(buffer.slice().order(ByteOrder.nativeOrder()), encoding, maxOf(1, channels), out, frameCap)
            }
            codec.releaseOutputBuffer(outIndex, false)
            if ((info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0 || out.size >= frameCap) {
              outputDone = true
            }
          }
        }
      }
      if (sampleRate <= 0) {
        throw OndeviceAiException(ErrorCodes.AUDIO_DECODE, DECODE_ERROR)
      }
      return DecodedAudio(out.toArray(), sampleRate, sampleRate, channels)
    } catch (e: OndeviceAiException) {
      throw e
    } catch (e: Throwable) {
      throw OndeviceAiException(ErrorCodes.AUDIO_DECODE, DECODE_ERROR, e)
    } finally {
      codec?.let {
        runCatching { it.stop() }
        runCatching { it.release() }
      }
      extractor.release()
    }
  }

  /** Converts one decoder output buffer to floats, averages the channels and appends. */
  private fun appendPcm(buffer: ByteBuffer, encoding: Int, channels: Int, out: MonoBuffer, frameCap: Long) {
    val bytesPerSample = when (encoding) {
      AudioFormat.ENCODING_PCM_8BIT -> 1
      AudioFormat.ENCODING_PCM_FLOAT, AudioFormat.ENCODING_PCM_32BIT -> 4
      AudioFormat.ENCODING_PCM_24BIT_PACKED -> 3
      else -> 2
    }
    val frames = buffer.remaining() / (bytesPerSample * channels)
    val inverseChannels = 1f / channels
    for (f in 0 until frames) {
      if (out.size >= frameCap) return
      var sum = 0f
      for (c in 0 until channels) {
        sum += when (encoding) {
          AudioFormat.ENCODING_PCM_FLOAT -> buffer.float
          AudioFormat.ENCODING_PCM_8BIT -> ((buffer.get().toInt() and 0xFF) - 128) / 128f
          AudioFormat.ENCODING_PCM_32BIT -> (buffer.int / 2147483648.0).toFloat()
          AudioFormat.ENCODING_PCM_24BIT_PACKED -> {
            val b0 = buffer.get().toInt() and 0xFF
            val b1 = buffer.get().toInt() and 0xFF
            val b2 = buffer.get().toInt()
            ((b2 shl 16) or (b1 shl 8) or b0) / 8388608f
          }
          else -> buffer.short / 32768f
        }
      }
      out.add(sum * inverseChannels)
    }
  }

  private fun MediaFormat.getIntegerOrNull(key: String): Int? =
    if (containsKey(key)) runCatching { getInteger(key) }.getOrNull() else null
}
