import ExpoModulesCore
import Foundation

/// Error codes surfaced to JS as `error.code` (same set as Android, see Errors.kt).
enum ErrorCodes {
  static let model = "E_MODEL"
  static let imageDecode = "E_IMAGE_DECODE"
  static let audioDecode = "E_AUDIO_DECODE"
  static let ocr = "E_OCR"
  static let pdfPassword = "E_PDF_PASSWORD"
  static let pdfEmpty = "E_PDF_EMPTY"
  static let pdfCorrupt = "E_PDF_CORRUPT"
  /// PDF parsed but a page could not be rendered here; callers should fall back to the server.
  static let pdfRender = "E_PDF_RENDER"
}

/// An Expo exception with an explicit code. No `cause` is attached on purpose: Expo appends the
/// cause's text to the message, and the JS wrapper expects a single "→ Caused by:" segment.
final class OndeviceAiError: Exception, @unchecked Sendable {
  private let errorCode: String
  private let message: String

  init(_ code: String, _ message: String, file: String = #fileID, line: UInt = #line, function: String = #function) {
    self.errorCode = code
    self.message = message
    super.init(file: file, line: line, function: function)
  }

  override var code: String {
    errorCode
  }

  override var reason: String {
    message
  }
}

/// Runs `body`, converting any non-Expo error into an `OndeviceAiError` with `code`.
func withErrorCode<T>(_ code: String, _ action: String, _ body: () throws -> T) throws -> T {
  do {
    return try body()
  } catch let error as Exception {
    throw error
  } catch {
    throw OndeviceAiError(code, "Failed to \(action): \(error.localizedDescription)")
  }
}

enum FileUris {
  /// File URL for `file://` URIs (percent-encoded or not) and bare absolute paths; nil otherwise.
  static func fileURL(_ uri: String) -> URL? {
    let value = uri.trimmingCharacters(in: .whitespacesAndNewlines)
    if value.hasPrefix("/") {
      return URL(fileURLWithPath: value)
    }
    if let url = URL(string: value), url.isFileURL {
      return url
    }
    if value.lowercased().hasPrefix("file://") {
      // Unencoded characters (spaces etc.) make URL(string:) fail on older iOS versions.
      let path = String(value.dropFirst("file://".count))
      return URL(fileURLWithPath: path.removingPercentEncoding ?? path)
    }
    return nil
  }

  /// Scratch directory inside Caches, e.g. Caches/ondevice-ai/pdf.
  static func cacheDirectory(_ name: String) throws -> URL {
    let base = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
    let dir = base.appendingPathComponent("ondevice-ai", isDirectory: true).appendingPathComponent(name, isDirectory: true)
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    return dir
  }

  /// Deletes files in `dir` older than `maxAge` seconds (best effort).
  static func pruneOldFiles(in dir: URL, maxAge: TimeInterval) {
    let fm = FileManager.default
    guard let files = try? fm.contentsOfDirectory(at: dir, includingPropertiesForKeys: [.contentModificationDateKey]) else {
      return
    }
    let cutoff = Date().addingTimeInterval(-maxAge)
    for file in files {
      let modified = (try? file.resourceValues(forKeys: [.contentModificationDateKey]))?.contentModificationDate
      if let modified, modified < cutoff {
        try? fm.removeItem(at: file)
      }
    }
  }
}
