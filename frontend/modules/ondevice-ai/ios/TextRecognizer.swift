import CoreGraphics
import Foundation
import MLKitTextRecognition
import MLKitVision
import UIKit
import Vision

/// Text recognition with the bundled ML Kit Text Recognition v2 (Latin) model: offline, CPU only and
/// the same engine as Android, so both platforms read a document the same way.
///
/// Apple Vision is the fallback for when ML Kit reports an error. It is not the first choice: its
/// line boxes and confidences differ from Android's, and it crashes (inside the system framework,
/// so it can't be caught) on devices without a GPU, such as the CPU-emulated test device.
enum DocumentTextRecognizer {
  /// Images larger than this (longest side) are scaled down; the server OCRs <= 2400 px.
  private static let maxPixelSize = 4096

  /// Loads the model on first use; one instance for the app's lifetime.
  private static let mlKit = TextRecognizer.textRecognizer(options: TextRecognizerOptions())
  /// One recognition at a time on the shared instance.
  private static let mlKitLock = NSLock()

  static func recognize(_ uri: String) throws -> [String: Any] {
    let started = Date()
    let image = try ImagePipeline.uprightOpaqueImage(uri, maxPixelSize: maxPixelSize)
    let decoded = Date()
    let lines: [[String: Any]]
    let engine: String
    do {
      lines = try mlKitLines(in: image)
      engine = "mlkit-text-recognition-v2"
    } catch let mlKitError {
      do {
        lines = try visionLines(in: image)
        engine = "apple-vision"
      } catch {
        throw OndeviceAiError(
          ErrorCodes.ocr,
          "Text recognition failed: \(mlKitError.localizedDescription) / \(error.localizedDescription)"
        )
      }
    }
    return [
      "width": image.width,
      "height": image.height,
      "lines": lines,
      "engine": engine,
      "timings": [
        "decodeMs": decoded.timeIntervalSince(started) * 1000,
        "ocrMs": Date().timeIntervalSince(decoded) * 1000,
      ],
    ]
  }

  /// Lines in ML Kit's block order; corners are TL, TR, BR, BL in pixels (like Android). ML Kit for
  /// iOS reports no line confidence; the JS layer treats a missing one as certain.
  private static func mlKitLines(in image: CGImage) throws -> [[String: Any]] {
    mlKitLock.lock()
    defer { mlKitLock.unlock() }
    // Synchronous API: callers run on the module's work queue, never on the main thread.
    let input = VisionImage(image: UIImage(cgImage: image, scale: 1, orientation: .up))
    let text = try mlKit.results(in: input)
    return text.blocks.flatMap { block in
      block.lines.map { line -> [String: Any] in
        let corners = line.cornerPoints.map { value -> [Double] in
          let point = value.cgPointValue
          return [Double(point.x), Double(point.y)]
        }
        return ["text": line.text, "corners": corners]
      }
    }
  }

  /// Apple Vision (accurate, en-US). The default request can fail without a GPU/Neural Engine; it is
  /// then retried with `usesCPUOnly` (deprecated in iOS 17 but still honoured).
  private static func visionLines(in image: CGImage) throws -> [[String: Any]] {
    let observations: [VNRecognizedTextObservation]
    do {
      observations = try perform(on: image, cpuOnly: false)
    } catch {
      observations = try perform(on: image, cpuOnly: true)
    }
    let width = Double(image.width)
    let height = Double(image.height)
    // Vision boxes are normalised with a bottom-left origin; convert to top-left pixels, TL/TR/BR/BL.
    func pixel(_ point: CGPoint) -> [Double] {
      [Double(point.x) * width, (1 - Double(point.y)) * height]
    }
    return observations.compactMap { observation -> [String: Any]? in
      guard let best = observation.topCandidates(1).first else { return nil }
      return [
        "text": best.string,
        "confidence": Double(best.confidence),
        "corners": [
          pixel(observation.topLeft),
          pixel(observation.topRight),
          pixel(observation.bottomRight),
          pixel(observation.bottomLeft),
        ],
      ]
    }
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
