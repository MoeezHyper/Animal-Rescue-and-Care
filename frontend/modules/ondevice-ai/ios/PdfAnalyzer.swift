import CoreGraphics
import Foundation
import ImageIO
import PDFKit

/// PDF page analysis with PDFKit, same rules and result shape as Android's PdfAnalyzer.kt
/// (server: `_extract_pdf_pages_locked`).
///
/// - Locked (user password) -> E_PDF_PASSWORD (PDFKit already tries the empty password, like
///   PyMuPDF's needs_pass); no pages -> E_PDF_EMPTY; unreadable -> E_PDF_CORRUPT.
/// - Text layer: PDFKit line selections re-sorted by position (top to bottom, left to right) and
///   fragments on the same baseline merged, the equivalent of PyMuPDF get_text(sort=True).
/// - Image-only pages: the crop box with /Rotate applied, rendered at min(dpi/72, maxDim/max(w,h))
///   onto white with Core Graphics, saved as PNG in Caches/ondevice-ai/pdf.
enum PdfAnalyzer {
  struct Options {
    let maxPages: Int
    let dpi: Double
    let maxDim: Double
    let minAlnum: Int
  }

  private static let corruptMessage = "Invalid or corrupted PDF file."
  private static let staleFileAge: TimeInterval = 60 * 60

  static func analyze(_ uri: String, options: Options) throws -> [String: Any] {
    guard let url = FileUris.fileURL(uri) else {
      throw OndeviceAiError(ErrorCodes.pdfCorrupt, corruptMessage)
    }
    guard let document = PDFDocument(url: url) else { // nil for non-PDF / unrepairable files
      throw OndeviceAiError(ErrorCodes.pdfCorrupt, corruptMessage)
    }
    if document.isLocked {
      throw OndeviceAiError(ErrorCodes.pdfPassword, "This PDF is password protected. Please upload an unlocked copy.")
    }
    let pageCount = document.pageCount
    if pageCount == 0 {
      throw OndeviceAiError(ErrorCodes.pdfEmpty, "The PDF has no pages.")
    }
    let maxPages = max(1, options.maxPages)
    let outputDir = try withErrorCode(ErrorCodes.pdfRender, "create the page cache") { try FileUris.cacheDirectory("pdf") }
    FileUris.pruneOldFiles(in: outputDir, maxAge: staleFileAge)

    var pages: [[String: Any]] = []
    for index in 0..<min(pageCount, maxPages) {
      guard let page = document.page(at: index) else {
        throw OndeviceAiError(ErrorCodes.pdfCorrupt, corruptMessage)
      }
      let lines = sortedLines(page)
      if alnumCount(lines) >= options.minAlnum {
        pages.append(["index": index, "source": "text", "lines": lines])
        continue
      }
      pages.append(try render(page, index: index, options: options, outputDir: outputDir))
    }
    return ["pageCount": pageCount, "truncated": pageCount > maxPages, "pages": pages]
  }

  /// Python `str.isalnum()` per code point: letters and numbers (Nd, Nl, No).
  private static func alnumCount(_ lines: [String]) -> Int {
    var count = 0
    for line in lines {
      for scalar in line.unicodeScalars {
        switch scalar.properties.generalCategory {
        case .uppercaseLetter, .lowercaseLetter, .titlecaseLetter, .modifierLetter, .otherLetter,
             .decimalNumber, .letterNumber, .otherNumber:
          count += 1
        default:
          break
        }
      }
    }
    return count
  }

  /// Text-layer lines in reading order. PDFKit's `page.string` order is not guaranteed, so line
  /// selections are sorted by position and fragments whose vertical centres overlap are merged.
  static func sortedLines(_ page: PDFPage) -> [String] {
    guard let all = page.selection(for: page.bounds(for: .cropBox)) else {
      return []
    }
    struct Fragment {
      let text: String
      let rect: CGRect
    }
    var fragments: [Fragment] = []
    for selection in all.selectionsByLine() {
      guard let raw = selection.string else { continue }
      let rect = selection.bounds(for: page)
      for piece in raw.components(separatedBy: .newlines) {
        let text = piece.trimmingCharacters(in: .whitespacesAndNewlines)
        if !text.isEmpty {
          fragments.append(Fragment(text: text, rect: rect))
        }
      }
    }
    // PDF y grows upward: higher midY first, then left to right.
    fragments.sort { a, b in
      a.rect.midY != b.rect.midY ? a.rect.midY > b.rect.midY : a.rect.minX < b.rect.minX
    }
    var rows: [[Fragment]] = []
    for fragment in fragments {
      if let first = rows.last?.first,
         abs(first.rect.midY - fragment.rect.midY) <= 0.55 * min(first.rect.height, fragment.rect.height) {
        rows[rows.count - 1].append(fragment)
      } else {
        rows.append([fragment])
      }
    }
    return rows.map { row in
      row.sorted { $0.rect.minX < $1.rect.minX }.map(\.text).joined(separator: " ")
    }
  }

  private static func render(_ page: PDFPage, index: Int, options: Options, outputDir: URL) throws -> [String: Any] {
    guard let cgPage = page.pageRef else {
      throw OndeviceAiError(ErrorCodes.pdfRender, "Could not render PDF page \(index + 1).")
    }
    let box = cgPage.getBoxRect(.cropBox)
    let rotation = ((Int(cgPage.rotationAngle) % 360) + 360) % 360
    let rotated = rotation == 90 || rotation == 270
    let pageW = rotated ? box.height : box.width // points, /Rotate applied (PyMuPDF page.rect)
    let pageH = rotated ? box.width : box.height
    let zoom = min(options.dpi / 72, options.maxDim / Double(max(pageW, pageH, 1)))
    let width = max(1, Int((Double(pageW) * zoom).rounded()))
    let height = max(1, Int((Double(pageH) * zoom).rounded()))

    guard let space = CGColorSpace(name: CGColorSpace.sRGB),
          let context = CGContext(
            data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
            space: space, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue
          ) else {
      throw OndeviceAiError(ErrorCodes.pdfRender, "Not enough memory to render PDF page \(index + 1).")
    }
    context.setFillColor(red: 1, green: 1, blue: 1, alpha: 1)
    context.fill(CGRect(x: 0, y: 0, width: width, height: height))
    context.interpolationQuality = .high
    context.setShouldAntialias(true)
    // Core Graphics space: origin bottom-left, y up. Scale points to pixels, then map the crop box
    // (PDF user space) onto [0, pageW] x [0, pageH] with the page's clockwise /Rotate applied.
    context.scaleBy(x: CGFloat(zoom), y: CGFloat(zoom))
    let x0 = box.minX, y0 = box.minY, w = box.width, h = box.height
    let transform: CGAffineTransform
    switch rotation {
    case 90: // (x, y) -> (y - y0, x0 + w - x)
      transform = CGAffineTransform(a: 0, b: -1, c: 1, d: 0, tx: -y0, ty: x0 + w)
    case 180: // (x, y) -> (x0 + w - x, y0 + h - y)
      transform = CGAffineTransform(a: -1, b: 0, c: 0, d: -1, tx: x0 + w, ty: y0 + h)
    case 270: // (x, y) -> (y0 + h - y, x - x0)
      transform = CGAffineTransform(a: 0, b: 1, c: -1, d: 0, tx: y0 + h, ty: -x0)
    default: // (x, y) -> (x - x0, y - y0)
      transform = CGAffineTransform(translationX: -x0, y: -y0)
    }
    context.concatenate(transform)
    context.clip(to: box)
    context.drawPDFPage(cgPage)

    guard let image = context.makeImage() else {
      throw OndeviceAiError(ErrorCodes.pdfRender, "Could not render PDF page \(index + 1).")
    }
    let fileURL = outputDir.appendingPathComponent("\(UUID().uuidString)-p\(index + 1).png")
    guard let destination = CGImageDestinationCreateWithURL(fileURL as CFURL, "public.png" as CFString, 1, nil) else {
      throw OndeviceAiError(ErrorCodes.pdfRender, "Could not save PDF page \(index + 1).")
    }
    CGImageDestinationAddImage(destination, image, nil)
    guard CGImageDestinationFinalize(destination) else {
      throw OndeviceAiError(ErrorCodes.pdfRender, "Could not save PDF page \(index + 1).")
    }
    return [
      "index": index,
      "source": "image",
      "imageUri": fileURL.absoluteString,
      "width": width,
      "height": height,
    ]
  }
}
