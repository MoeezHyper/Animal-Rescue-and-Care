import CoreGraphics
import Foundation
import ImageIO

/// An opaque RGB image; each pixel is packed as 0x00RRGGBB.
struct RgbImage {
  let width: Int
  let height: Int
  var pixels: [UInt32]
}

/// Header information: stored size and EXIF orientation (1...8).
struct ImageProbe {
  let storedWidth: Int
  let storedHeight: Int
  let orientation: Int

  var swapsAxes: Bool { (5...8).contains(orientation) }
  /// Size of the upright image (PIL `ImageOps.exif_transpose`).
  var width: Int { swapsAxes ? storedHeight : storedWidth }
  var height: Int { swapsAxes ? storedWidth : storedHeight }
}

/// Model-input pixel = image pixel * ratio + pad.
struct LetterboxGeometry {
  let ratio: Double
  let padX: Int
  let padY: Int
}

/// One ultralytics `LetterBox` call worked out in advance (see ImagePipeline.kt `planLetterbox`):
/// the image is resized to resizedWidth x resizedHeight and placed at (padLeft, padTop) on an
/// inputWidth x inputHeight canvas filled with 114.
struct LetterboxPlan {
  let inputWidth: Int
  let inputHeight: Int
  let resizedWidth: Int
  let resizedHeight: Int
  let padLeft: Int
  let padTop: Int
  let ratio: Double

  /// Signature key of the multi-shape model that takes this input shape.
  var signatureKey: String { "h\(inputHeight)_w\(inputWidth)" }
}

/// Image preprocessing mirroring the Flask service; see ImagePipeline.kt for the full rationale.
///
/// iOS specifics:
/// - JPEGs are decoded by JpegDecoder.c, which gives libjpeg's exact pixels (ImageIO's differ by
///   +-1, enough to move the breed model's confidence by ~0.05); ImageIO is the fallback for other
///   formats and for JPEG kinds it doesn't handle.
/// - Photos are decoded at full size and rotated here, except huge JPEGs that the server itself
///   draft-decodes (ImageIO's thumbnail downscale then stands in for libjpeg's DCT scaling); the
///   cap to 640 px uses the same PIL-style Lanczos as Android.
/// - Pixels are drawn into a context using the image's own RGB colour space, so values stay raw
///   (PIL ignores ICC profiles) instead of being colour-matched to sRGB.
/// - The JPEG round trip is libjpeg's own arithmetic (JpegRoundTrip.swift), not ImageIO's encoder.
enum ImagePipeline {
  static let invalidImageMessage = "Invalid or unsupported image file. Please upload a JPEG, PNG or WEBP photo."
  private static let maxImagePixels = 100_000_000
  private static let padValue: Float = 114.0 / 255.0

  // MARK: - Decoding

  static func openSource(_ uri: String, code: String) throws -> CGImageSource {
    guard let url = FileUris.fileURL(uri) else {
      throw OndeviceAiError(code, "Unsupported image URI. Expected a file:// URI.")
    }
    guard let source = CGImageSourceCreateWithURL(url as CFURL, [kCGImageSourceShouldCache: false] as CFDictionary),
          CGImageSourceGetCount(source) > 0 else {
      throw OndeviceAiError(code, invalidImageMessage)
    }
    return source
  }

  static func probe(_ source: CGImageSource, code: String) throws -> ImageProbe {
    guard let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
          let width = (properties[kCGImagePropertyPixelWidth] as? NSNumber)?.intValue,
          let height = (properties[kCGImagePropertyPixelHeight] as? NSNumber)?.intValue,
          width > 0, height > 0 else {
      throw OndeviceAiError(code, invalidImageMessage)
    }
    if width * height > maxImagePixels {
      throw OndeviceAiError(
        code,
        "Image is too large (\(width)x\(height)). Please upload a photo under \(maxImagePixels / 1_000_000) megapixels."
      )
    }
    let orientation = (properties[kCGImagePropertyOrientation] as? NSNumber)?.intValue ?? 1
    return ImageProbe(storedWidth: width, storedHeight: height, orientation: (1...8).contains(orientation) ? orientation : 1)
  }

  /// Upright image whose longest side is at most `maxPixelSize`.
  static func uprightImage(_ source: CGImageSource, maxPixelSize: Int, code: String) throws -> CGImage {
    let options: [CFString: Any] = [
      kCGImageSourceCreateThumbnailFromImageAlways: true,
      kCGImageSourceCreateThumbnailWithTransform: true,
      kCGImageSourceShouldCacheImmediately: true,
      kCGImageSourceThumbnailMaxPixelSize: max(1, maxPixelSize),
    ]
    guard let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else {
      throw OndeviceAiError(code, invalidImageMessage)
    }
    return image
  }

  /// Draws `image` over white into an RGBA8 buffer and packs it as RGB.
  static func rgbPixels(_ image: CGImage) throws -> RgbImage {
    let width = image.width
    let height = image.height
    var bytes = [UInt8](repeating: 0, count: width * height * 4)
    let rgbSpaces: [CGColorSpace] = [
      image.colorSpace.flatMap { $0.model == .rgb ? $0 : nil },
      CGColorSpace(name: CGColorSpace.sRGB),
    ].compactMap { $0 }
    let drawn = bytes.withUnsafeMutableBytes { buffer -> Bool in
      for space in rgbSpaces {
        guard let context = CGContext(
          data: buffer.baseAddress,
          width: width,
          height: height,
          bitsPerComponent: 8,
          bytesPerRow: width * 4,
          space: space,
          bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        ) else {
          continue
        }
        let rect = CGRect(x: 0, y: 0, width: width, height: height)
        context.setFillColor(red: 1, green: 1, blue: 1, alpha: 1) // flatten transparency onto white
        context.fill(rect)
        context.interpolationQuality = .none
        context.draw(image, in: rect)
        return true
      }
      return false
    }
    guard drawn else {
      throw OndeviceAiError(ErrorCodes.imageDecode, invalidImageMessage)
    }
    var pixels = [UInt32](repeating: 0, count: width * height)
    bytes.withUnsafeBufferPointer { src in
      pixels.withUnsafeMutableBufferPointer { dst in
        for i in 0..<(width * height) {
          let o = i * 4
          dst[i] = (UInt32(src[o]) << 16) | (UInt32(src[o + 1]) << 8) | UInt32(src[o + 2])
        }
      }
    }
    return RgbImage(width: width, height: height, pixels: pixels)
  }

  /// Applies an EXIF orientation (1...8) to stored pixels (PIL `ImageOps.exif_transpose`).
  static func upright(_ image: RgbImage, orientation: Int) -> RgbImage {
    let w = image.width
    let h = image.height
    let swaps = (5...8).contains(orientation)
    // Source index of output pixel (x, y) = origin + x * dx + y * dy.
    var (origin, dx, dy) = (0, 1, w)
    switch orientation {
    case 2: (origin, dx, dy) = (w - 1, -1, w)
    case 3: (origin, dx, dy) = (w * h - 1, -1, -w)
    case 4: (origin, dx, dy) = ((h - 1) * w, 1, -w)
    case 5: (origin, dx, dy) = (0, w, 1)
    case 6: (origin, dx, dy) = ((h - 1) * w, -w, 1)
    case 7: (origin, dx, dy) = (w * h - 1, -w, -1)
    case 8: (origin, dx, dy) = (w - 1, w, -1)
    default: return image
    }
    let outW = swaps ? h : w
    let outH = swaps ? w : h
    var pixels = [UInt32](repeating: 0, count: w * h)
    image.pixels.withUnsafeBufferPointer { src in
      pixels.withUnsafeMutableBufferPointer { dst in
        for y in 0..<outH {
          var from = origin + y * dy
          for x in 0..<outW {
            dst[y * outW + x] = src[from]
            from += dx
          }
        }
      }
    }
    return RgbImage(width: outW, height: outH, pixels: pixels)
  }

  /// The JPEG at `uri` decoded with libjpeg's arithmetic (JpegDecoder.c), stored orientation, or
  /// nil when that decoder can't read it.
  static func libjpegDecode(_ uri: String, maxPixels: Int) -> RgbImage? {
    guard let url = FileUris.fileURL(uri), let data = try? Data(contentsOf: url, options: .alwaysMapped) else {
      return nil
    }
    var out = OndeviceJpegImage(width: 0, height: 0, pixels: nil)
    let status = data.withUnsafeBytes { raw -> Int32 in
      guard let base = raw.bindMemory(to: UInt8.self).baseAddress else { return -1 }
      return OndeviceJpegDecode(base, raw.count, Int64(maxPixels), &out)
    }
    guard status == 0, let pixels = out.pixels else { return nil }
    defer { free(pixels) }
    let width = Int(out.width)
    let height = Int(out.height)
    return RgbImage(width: width, height: height, pixels: Array(UnsafeBufferPointer(start: pixels, count: width * height)))
  }

  // MARK: - Detector input

  /// Server DRAFT_DECODE_MIN_PIXELS.
  private static let draftDecodeMinPixels = 24_000_000

  /// The scale PIL's JPEG `draft` picks in the server's `decode_image_rgb` (1 = full decode);
  /// same rule as ImagePipeline.kt `serverDraftScale` (unit-tested there against Pillow).
  static func serverDraftScale(storedWidth: Int, storedHeight: Int, isJpeg: Bool, maxDim: Int) -> Int {
    guard isJpeg, maxDim > 0 else { return 1 }
    let longSide = max(storedWidth, storedHeight)
    guard storedWidth * storedHeight > draftDecodeMinPixels, longSide > 2 * maxDim else { return 1 }
    let scale = Double(maxDim) / Double(longSide)
    let requestW = max(1, Int(Double(storedWidth) * scale))
    let requestH = max(1, Int(Double(storedHeight) * scale))
    let limit = min(storedWidth / requestW, storedHeight / requestH)
    return [8, 4, 2, 1].first { limit >= $0 } ?? 1
  }

  /// Upright RGB image capped at `maxDim` (Lanczos) and JPEG round-tripped, plus the original geometry.
  static func prepareForDetector(_ uri: String, maxDim: Int, jpegQuality: Int) throws -> (RgbImage, ImageProbe) {
    let source = try openSource(uri, code: ErrorCodes.imageDecode)
    let info = try probe(source, code: ErrorCodes.imageDecode)
    let longSide = max(info.width, info.height)
    // Decode at full size unless the server would draft-decode (huge JPEGs only); pre-shrinking
    // ordinary 9-12 MP photos shifted breed confidence by ~0.045 on a real photo.
    let isJpeg = (CGImageSourceGetType(source) as String?) == "public.jpeg"
    let draft = serverDraftScale(storedWidth: info.storedWidth, storedHeight: info.storedHeight, isJpeg: isJpeg, maxDim: maxDim)
    let decodeLimit = (longSide + draft - 1) / draft
    var image: RgbImage
    if draft == 1, isJpeg, let decoded = libjpegDecode(uri, maxPixels: draftDecodeMinPixels) {
      image = upright(decoded, orientation: info.orientation)
    } else if draft == 1, let stored = CGImageSourceCreateImageAtIndex(source, 0, nil) {
      // Plain decode + own rotation: the thumbnail API may resample even at full size.
      image = upright(try rgbPixels(stored), orientation: info.orientation)
    } else {
      image = try rgbPixels(uprightImage(source, maxPixelSize: decodeLimit, code: ErrorCodes.imageDecode))
    }
    // The server caps the size it actually decoded: int(w * (IMAGE_MAX_DIM / max_dim)).
    var targetW = image.width
    var targetH = image.height
    let decodedLong = max(image.width, image.height)
    if maxDim > 0 && decodedLong > maxDim {
      let scale = Double(maxDim) / Double(decodedLong)
      targetW = max(1, Int(Double(image.width) * scale))
      targetH = max(1, Int(Double(image.height) * scale))
    }
    if image.width != targetW || image.height != targetH {
      image = resizeLanczos(image, outW: targetW, outH: targetH)
    }
    if (1...100).contains(jpegQuality) {
      image = JpegRoundTrip.apply(image, quality: jpegQuality)
    }
    return (image, info)
  }

  /// Letterboxes to size x size (ultralytics LetterBox(auto=False), pad 114, centred) and returns
  /// NHWC float32 RGB in 0...1 as raw bytes.
  /// ultralytics `LetterBox(new_shape=(targetHeight, targetWidth), auto, stride)` geometry with
  /// Python's round-half-even (ultralytics 8.4 data/augment.py; see ImagePipeline.kt):
  /// r = min(H/h, W/w); new_unpad = (round(w*r), round(h*r)); pad = target - new_unpad
  /// (mod stride when auto); split as round(pad/2 - 0.1) / round(pad/2 + 0.1).
  static func planLetterbox(width: Int, height: Int, targetHeight: Int, targetWidth: Int, auto: Bool, stride: Int) -> LetterboxPlan {
    let r = min(Double(targetHeight) / Double(height), Double(targetWidth) / Double(width))
    let newW = max(1, Int((Double(width) * r).rounded(.toNearestOrEven)))
    let newH = max(1, Int((Double(height) * r).rounded(.toNearestOrEven)))
    var dw = targetWidth - newW
    var dh = targetHeight - newH
    if auto {
      dw = ((dw % stride) + stride) % stride
      dh = ((dh % stride) + stride) % stride
    }
    let left = Int((Double(dw) / 2 - 0.1).rounded(.toNearestOrEven))
    let right = Int((Double(dw) / 2 + 0.1).rounded(.toNearestOrEven))
    let top = Int((Double(dh) / 2 - 0.1).rounded(.toNearestOrEven))
    let bottom = Int((Double(dh) / 2 + 0.1).rounded(.toNearestOrEven))
    return LetterboxPlan(
      inputWidth: newW + left + right, inputHeight: newH + top + bottom,
      resizedWidth: newW, resizedHeight: newH, padLeft: left, padTop: top, ratio: r
    )
  }

  /// Legacy square letterbox (`LetterBox(auto=False)` to size x size).
  static func letterbox(_ image: RgbImage, size: Int) -> (Data, LetterboxGeometry) {
    let plan = planLetterbox(width: image.width, height: image.height, targetHeight: size, targetWidth: size, auto: false, stride: 32)
    return (letterbox(image, plan: plan), LetterboxGeometry(ratio: plan.ratio, padX: plan.padLeft, padY: plan.padTop))
  }

  /// cv2 INTER_LINEAR resize to the plan's resized size (skipped when it already matches), then
  /// the 114-padded canvas as NHWC float32 RGB 0..1 (inputHeight x inputWidth x 3).
  static func letterbox(_ image: RgbImage, plan: LetterboxPlan) -> Data {
    let newW = plan.resizedWidth
    let newH = plan.resizedHeight
    let outW = plan.inputWidth
    let outH = plan.inputHeight
    let top = plan.padTop
    let left = plan.padLeft
    let resized = (newW == image.width && newH == image.height) ? image : resizeBilinearCv(image, outW: newW, outH: newH)

    var floats = [Float](repeating: padValue, count: outW * outH * 3)
    resized.pixels.withUnsafeBufferPointer { src in
      floats.withUnsafeMutableBufferPointer { dst in
        for y in 0..<newH {
          let outY = y + top
          guard outY >= 0 && outY < outH else { continue }
          for x in 0..<newW {
            let outX = x + left
            guard outX >= 0 && outX < outW else { continue }
            let p = src[y * newW + x]
            let o = (outY * outW + outX) * 3
            dst[o] = Float((p >> 16) & 0xFF) / 255
            dst[o + 1] = Float((p >> 8) & 0xFF) / 255
            dst[o + 2] = Float(p & 0xFF) / 255
          }
        }
      }
    }
    return floats.withUnsafeBufferPointer { Data(buffer: $0) }
  }

  // MARK: - OCR input

  /// Upright, opaque image for text recognition, longest side <= `maxPixelSize`.
  static func uprightOpaqueImage(_ uri: String, maxPixelSize: Int) throws -> CGImage {
    let source = try openSource(uri, code: ErrorCodes.ocr)
    let info = try probe(source, code: ErrorCodes.ocr)
    let image = try uprightImage(source, maxPixelSize: min(max(info.width, info.height), maxPixelSize), code: ErrorCodes.ocr)
    switch image.alphaInfo {
    case .none, .noneSkipFirst, .noneSkipLast:
      return image
    default:
      // Transparent pixels would read as black; composite onto white like the server.
      let width = image.width
      let height = image.height
      guard let space = CGColorSpace(name: CGColorSpace.sRGB),
            let context = CGContext(
              data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
              space: space, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue
            ) else {
        return image
      }
      let rect = CGRect(x: 0, y: 0, width: width, height: height)
      context.setFillColor(red: 1, green: 1, blue: 1, alpha: 1)
      context.fill(rect)
      context.draw(image, in: rect)
      return context.makeImage() ?? image
    }
  }

  // MARK: - Pixel operations

  private static func lanczos(_ x: Double) -> Double {
    if x <= -3 || x >= 3 { return 0 }
    return sinc(x) * sinc(x / 3)
  }

  private static func sinc(_ x: Double) -> Double {
    if x == 0 { return 1 }
    let px = Double.pi * x
    return sin(px) / px
  }

  private static let precisionBits = 32 - 8 - 2

  private struct Coefficients {
    let start: [Int]
    let count: [Int]
    let weights: [Int32]
    let stride: Int
  }

  /// PIL `precompute_coeffs` for the Lanczos filter, 22-bit fixed point.
  private static func lanczosCoefficients(inSize: Int, outSize: Int) -> Coefficients {
    let scale = Double(inSize) / Double(outSize)
    let filterScale = max(scale, 1)
    let support = 3 * filterScale
    let stride = Int(support.rounded(.up)) * 2 + 1
    var start = [Int](repeating: 0, count: outSize)
    var count = [Int](repeating: 0, count: outSize)
    var weights = [Int32](repeating: 0, count: outSize * stride)
    var tmp = [Double](repeating: 0, count: stride)
    for xx in 0..<outSize {
      let center = (Double(xx) + 0.5) * scale
      var xmin = Int(center - support + 0.5) // C cast truncates toward zero, like PIL
      if xmin < 0 { xmin = 0 }
      var xmax = Int(center + support + 0.5)
      if xmax > inSize { xmax = inSize }
      xmax -= xmin
      var total = 0.0
      for x in 0..<xmax {
        let w = lanczos((Double(x + xmin) - center + 0.5) / filterScale)
        tmp[x] = w
        total += w
      }
      for x in 0..<xmax {
        let w = total != 0 ? tmp[x] / total : 0
        weights[xx * stride + x] = Int32(w * Double(1 << precisionBits) + (w < 0 ? -0.5 : 0.5))
      }
      start[xx] = xmin
      count[xx] = xmax
    }
    return Coefficients(start: start, count: count, weights: weights, stride: stride)
  }

  @inline(__always)
  private static func clip8(_ value: Int) -> UInt32 {
    let v = value >> precisionBits
    return UInt32(v < 0 ? 0 : (v > 255 ? 255 : v))
  }

  /// PIL `Image.resize(size, Image.LANCZOS)`: horizontal then vertical pass, 8-bit between passes.
  static func resizeLanczos(_ image: RgbImage, outW: Int, outH: Int) -> RgbImage {
    var current = image
    let half = 1 << (precisionBits - 1)
    if outW != current.width {
      let c = lanczosCoefficients(inSize: current.width, outSize: outW)
      let inW = current.width
      let h = current.height
      var dst = [UInt32](repeating: 0, count: outW * h)
      current.pixels.withUnsafeBufferPointer { src in
        c.weights.withUnsafeBufferPointer { weights in
          dst.withUnsafeMutableBufferPointer { out in
            for y in 0..<h {
              let rowIn = y * inW
              for x in 0..<outW {
                var sr = half, sg = half, sb = half
                let xmin = c.start[x]
                let k = x * c.stride
                for i in 0..<c.count[x] {
                  let p = src[rowIn + xmin + i]
                  let wgt = Int(weights[k + i])
                  sr += Int((p >> 16) & 0xFF) * wgt
                  sg += Int((p >> 8) & 0xFF) * wgt
                  sb += Int(p & 0xFF) * wgt
                }
                out[y * outW + x] = (clip8(sr) << 16) | (clip8(sg) << 8) | clip8(sb)
              }
            }
          }
        }
      }
      current = RgbImage(width: outW, height: h, pixels: dst)
    }
    if outH != current.height {
      let c = lanczosCoefficients(inSize: current.height, outSize: outH)
      let w = current.width
      var dst = [UInt32](repeating: 0, count: w * outH)
      current.pixels.withUnsafeBufferPointer { src in
        c.weights.withUnsafeBufferPointer { weights in
          dst.withUnsafeMutableBufferPointer { out in
            for y in 0..<outH {
              let ymin = c.start[y]
              let k = y * c.stride
              for x in 0..<w {
                var sr = half, sg = half, sb = half
                for i in 0..<c.count[y] {
                  let p = src[(ymin + i) * w + x]
                  let wgt = Int(weights[k + i])
                  sr += Int((p >> 16) & 0xFF) * wgt
                  sg += Int((p >> 8) & 0xFF) * wgt
                  sb += Int(p & 0xFF) * wgt
                }
                out[y * w + x] = (clip8(sr) << 16) | (clip8(sg) << 8) | clip8(sb)
              }
            }
          }
        }
      }
      current = RgbImage(width: w, height: outH, pixels: dst)
    }
    return current
  }

  private struct LinearAxis {
    var index0: [Int]
    var index1: [Int]
    var weight0: [Int]
    var weight1: [Int]
  }

  private static let resizeCoefScale: Float = 2048 // 1 << INTER_RESIZE_COEF_BITS (11)

  /// OpenCV INTER_LINEAR source indices and 11-bit weights for one axis.
  /// `clampWeights` = true is cv::resize's X axis (out-of-range positions snap to the edge pixel
  /// with weights 1/0). The Y axis keeps the unclamped fraction and only clamps the row indices
  /// (resizeGeneric_ fetches rows with clip()), which changes the rounding of the first/last rows.
  private static func linearAxis(inSize: Int, outSize: Int, clampWeights: Bool = true) -> LinearAxis {
    let scale = Double(inSize) / Double(outSize)
    var axis = LinearAxis(
      index0: [Int](repeating: 0, count: outSize),
      index1: [Int](repeating: 0, count: outSize),
      weight0: [Int](repeating: 0, count: outSize),
      weight1: [Int](repeating: 0, count: outSize)
    )
    for d in 0..<outSize {
      var f = Float((Double(d) + 0.5) * scale - 0.5)
      var s = Int(f.rounded(.down))
      f -= Float(s)
      if !clampWeights {
        axis.index0[d] = min(max(s, 0), inSize - 1)
        axis.index1[d] = min(max(s + 1, 0), inSize - 1)
        axis.weight0[d] = Int(((1 - f) * resizeCoefScale).rounded(.toNearestOrEven))
        axis.weight1[d] = Int((f * resizeCoefScale).rounded(.toNearestOrEven))
        continue
      }
      if s < 0 {
        f = 0
        s = 0
      }
      if s >= inSize - 1 {
        f = 0
        s = inSize - 1
      }
      axis.index0[d] = s
      axis.index1[d] = min(s + 1, inSize - 1)
      axis.weight0[d] = Int(((1 - f) * resizeCoefScale).rounded(.toNearestOrEven))
      axis.weight1[d] = Int((f * resizeCoefScale).rounded(.toNearestOrEven))
    }
    return axis
  }

  /// `cv2.resize(..., interpolation=cv2.INTER_LINEAR)` for 8-bit RGB (half-pixel centres): exact
  /// 11-bit horizontal pass, and OpenCV's SIMD vertical rounding
  /// `((((row0 >> 4) * b0) >> 16) + (((row1 >> 4) * b1) >> 16) + 2) >> 2` (see ImagePipeline.kt).
  static func resizeBilinearCv(_ image: RgbImage, outW: Int, outH: Int) -> RgbImage {
    let inW = image.width
    let ax = linearAxis(inSize: inW, outSize: outW)
    let ay = linearAxis(inSize: image.height, outSize: outH, clampWeights: false)
    var dst = [UInt32](repeating: 0, count: outW * outH)
    image.pixels.withUnsafeBufferPointer { src in
      dst.withUnsafeMutableBufferPointer { out in
        for y in 0..<outH {
          let row0 = ay.index0[y] * inW
          let row1 = ay.index1[y] * inW
          let b0 = ay.weight0[y]
          let b1 = ay.weight1[y]
          for x in 0..<outW {
            let p00 = src[row0 + ax.index0[x]]
            let p01 = src[row0 + ax.index1[x]]
            let p10 = src[row1 + ax.index0[x]]
            let p11 = src[row1 + ax.index1[x]]
            let a0 = ax.weight0[x]
            let a1 = ax.weight1[x]
            var packed: UInt32 = 0
            for shiftBits in stride(from: 16, through: 0, by: -8) {
              let s = UInt32(shiftBits)
              let h0 = Int((p00 >> s) & 0xFF) * a0 + Int((p01 >> s) & 0xFF) * a1
              let h1 = Int((p10 >> s) & 0xFF) * a0 + Int((p11 >> s) & 0xFF) * a1
              var v = ((((h0 >> 4) * b0) >> 16) + (((h1 >> 4) * b1) >> 16) + 2) >> 2
              v = v < 0 ? 0 : (v > 255 ? 255 : v)
              packed |= UInt32(v) << s
            }
            out[y * outW + x] = packed
          }
        }
      }
    }
    return RgbImage(width: outW, height: outH, pixels: dst)
  }
}
