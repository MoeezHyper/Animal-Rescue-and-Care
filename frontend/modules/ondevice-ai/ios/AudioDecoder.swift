import AVFoundation
import Foundation

/// Decodes audio to mono float32 at a target rate like `librosa.load(sr=..., mono=True, duration=...)`:
/// native-rate decode (AVAudioFile, float32) -> first `maxSeconds` -> channel average -> Resampler.
///
/// AVFoundation reads WAV/AIFF/CAF, M4A/AAC, MP3, AMR/3GP and FLAC. It does not read Ogg
/// (Vorbis/Opus) or WebM, so those fail with E_AUDIO_DECODE and the app falls back to the server.
enum AudioDecoder {
  private static let decodeError =
    "Unsupported or corrupt audio file. Please upload a WAV, MP3, M4A, AAC, OGG or WEBM recording."

  struct Result {
    let samples: [Float]
    let sourceSampleRate: Int
    let channels: Int
  }

  static func decode(_ uri: String, targetRate: Int, maxSeconds: Double) throws -> Result {
    guard let url = FileUris.fileURL(uri) else {
      throw OndeviceAiError(ErrorCodes.audioDecode, "Unsupported audio URI. Expected a file:// URI.")
    }
    let file: AVAudioFile
    do {
      file = try AVAudioFile(forReading: url)
    } catch {
      throw OndeviceAiError(ErrorCodes.audioDecode, decodeError)
    }
    let format = file.processingFormat // deinterleaved float32 at the file's sample rate
    let sampleRate = Int(format.sampleRate.rounded())
    let channels = Int(format.channelCount)
    guard sampleRate > 0, channels > 0 else {
      throw OndeviceAiError(ErrorCodes.audioDecode, decodeError)
    }
    var framesLeft = file.length
    if maxSeconds > 0 {
      // librosa.load(duration=...) reads int(duration * sr_native) frames (truncation).
      framesLeft = min(framesLeft, AVAudioFramePosition(maxSeconds * format.sampleRate))
    }

    var mono = [Float]()
    mono.reserveCapacity(Int(max(0, framesLeft)))
    let chunk: AVAudioFrameCount = 65_536
    guard let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: chunk) else {
      throw OndeviceAiError(ErrorCodes.audioDecode, decodeError)
    }
    let inverseChannels = 1 / Float(channels)
    while framesLeft > 0 {
      let want = AVAudioFrameCount(min(Int64(chunk), framesLeft))
      do {
        try file.read(into: buffer, frameCount: want)
      } catch {
        if mono.isEmpty {
          throw OndeviceAiError(ErrorCodes.audioDecode, decodeError)
        }
        break // keep what decoded before a truncated tail, like librosa/audioread
      }
      let got = Int(buffer.frameLength)
      if got == 0 { break }
      guard let data = buffer.floatChannelData else {
        throw OndeviceAiError(ErrorCodes.audioDecode, decodeError)
      }
      for frame in 0..<got {
        var sum: Float = 0
        for channel in 0..<channels {
          sum += data[channel][frame]
        }
        mono.append(sum * inverseChannels)
      }
      framesLeft -= AVAudioFramePosition(got)
    }
    if mono.isEmpty {
      throw OndeviceAiError(ErrorCodes.audioDecode, "Audio file is empty or unreadable.")
    }
    let resampled = Resampler.resample(mono, from: sampleRate, to: targetRate)
    return Result(samples: resampled, sourceSampleRate: sampleRate, channels: channels)
  }
}
