import CoreGraphics
import Foundation
import Vision

/// Text recognition with Apple Vision (VNRecognizeTextRequest, accurate, en-US).
///
/// Notes:
/// - Vision confidences are coarse (often 0.3 / 0.5 / 1.0) and not calibrated like ML Kit's.
/// - On GPU/ANE-less environments (simulators, CPU-emulated devices) the default request can fail;
///   it is then retried with `usesCPUOnly` (deprecated in iOS 17 but still honoured).
enum TextRecognizer {
  /// Longest side handed to Vision (it downsamples internally anyway).
  private static let maxPixelSize = 4096

  static func recognize(_ uri: String) throws -> [String: Any] {
    let started = Date()
    let image = try ImagePipeline.uprightOpaqueImage(uri, maxPixelSize: maxPixelSize)
    let decoded = Date()
    let observations: [VNRecognizedTextObservation]
    do {
      observations = try perform(on: image, cpuOnly: false)
    } catch {
      do {
        observations = try perform(on: image, cpuOnly: true)
      } catch {
        throw OndeviceAiError(ErrorCodes.ocr, "Text recognition failed: \(error.localizedDescription)")
      }
    }
    let finished = Date()

    let width = Double(image.width)
    let height = Double(image.height)
    // Vision boxes are normalised with a bottom-left origin; convert to top-left pixels, TL/TR/BR/BL.
    func pixel(_ point: CGPoint) -> [Double] {
      [Double(point.x) * width, (1 - Double(point.y)) * height]
    }
    var lines: [[String: Any]] = []
    for observation in observations {
      guard let best = observation.topCandidates(1).first else { continue }
      lines.append([
        "text": best.string,
        "confidence": Double(best.confidence),
        "corners": [
          pixel(observation.topLeft),
          pixel(observation.topRight),
          pixel(observation.bottomRight),
          pixel(observation.bottomLeft),
        ],
      ])
    }
    return [
      "width": image.width,
      "height": image.height,
      "lines": lines,
      "engine": "apple-vision",
      "timings": [
        "decodeMs": decoded.timeIntervalSince(started) * 1000,
        "ocrMs": finished.timeIntervalSince(decoded) * 1000,
      ],
    ]
  }

  private static func perform(on image: CGImage, cpuOnly: Bool) throws -> [VNRecognizedTextObservation] {
    let request = VNRecognizeTextRequest()
    request.recognitionLevel = .accurate
    request.recognitionLanguages = ["en-US"]
    request.usesLanguageCorrection = true
    if cpuOnly {
      request.usesCPUOnly = true
    }
    let handler = VNImageRequestHandler(cgImage: image, orientation: .up, options: [:])
    try handler.perform([request])
    return request.results ?? []
  }
}
