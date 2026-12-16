import Foundation

/// Band-limited windowed-sinc resampler, identical to Android's Resampler.kt (see there for the
/// filter design): Kaiser beta 8.6, +/-64 zero crossings of the lower rate, cutoff 0.479 of the
/// lower rate, zero delay, output length ceil(n * out / in) like librosa.resample.
/// Used instead of AVAudioConverter so both platforms produce the same samples.
enum Resampler {
  private static let halfWidth = 64
  private static let tableDensity = 512
  private static let cutoff = 0.958
  private static let kaiserBeta = 8.6

  private static let table: [Float] = {
    let n = halfWidth * tableDensity
    var values = [Float](repeating: 0, count: n + 2)
    let i0Beta = besselI0(kaiserBeta)
    for i in 0...n {
      let t = Double(i) / Double(tableDensity)
      let x = cutoff * t
      let sincValue = x == 0 ? 1.0 : sin(Double.pi * x) / (Double.pi * x)
      let ratio = t / Double(halfWidth)
      let window = besselI0(kaiserBeta * (max(0, 1 - ratio * ratio)).squareRoot()) / i0Beta
      values[i] = Float(cutoff * sincValue * window)
    }
    return values
  }()

  private static func besselI0(_ x: Double) -> Double {
    var sum = 1.0
    var term = 1.0
    let half = x / 2
    for k in 1..<200 {
      let q = half / Double(k)
      term *= q * q
      sum += term
      if term < sum * 1e-17 { break }
    }
    return sum
  }

  static func resample(_ input: [Float], from inRate: Int, to outRate: Int) -> [Float] {
    if inRate == outRate || input.isEmpty {
      return input
    }
    let ratio = Double(outRate) / Double(inRate)
    let outLength = Int((Double(input.count) * ratio).rounded(.up))
    var output = [Float](repeating: 0, count: outLength)
    let scale = min(1.0, ratio)
    let reach = Double(halfWidth) / scale
    let step = scale * Double(tableDensity)
    let tableEnd = halfWidth * tableDensity
    let last = input.count - 1

    table.withUnsafeBufferPointer { h in
      input.withUnsafeBufferPointer { x in
        output.withUnsafeMutableBufferPointer { y in
          for n in 0..<outLength {
            let t = Double(n * inRate) / Double(outRate)
            var k = max(0, Int((t - reach).rounded(.up)))
            let kEnd = min(last, Int((t + reach).rounded(.down)))
            var acc = 0.0
            while k <= kEnd {
              let pos = abs(t - Double(k)) * step
              let i = Int(pos)
              if i < tableEnd {
                let frac = Float(pos - Double(i))
                let value = h[i] + frac * (h[i + 1] - h[i])
                acc += Double(x[k] * value)
              }
              k += 1
            }
            y[n] = Float(acc * scale)
          }
        }
      }
    }
    return output
  }
}
