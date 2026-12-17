import Foundation

/// The pixel effect of "save as JPEG, then decode" exactly as libjpeg(-turbo) does it: 4:2:0 chroma,
/// accurate integer DCT (islow) and fancy upsampling, which is what Pillow + OpenCV on the server and
/// `Bitmap.compress` on Android use. Only the lossless entropy coding is left out.
///
/// Why not ImageIO: its quality scale and quantisation tables differ from libjpeg's, and the breed
/// model is sensitive to the JPEG artefacts it was validated with (dog_stray.jpg: Shiba 0.68 with
/// libjpeg quality 90, 0.48 with ImageIO at 0.9, plus a wrong "mixed breed" flag).
///
/// Checked bit for bit against Pillow -> cv2.imdecode on photos, noise and 1x1...640x640 sizes.
enum JpegRoundTrip {
  private static let luminanceTable: [Int] = [
    16, 11, 10, 16, 24, 40, 51, 61, 12, 12, 14, 19, 26, 58, 60, 55,
    14, 13, 16, 24, 40, 57, 69, 56, 14, 17, 22, 29, 51, 87, 80, 62,
    18, 22, 37, 56, 68, 109, 103, 77, 24, 35, 55, 64, 81, 104, 113, 92,
    49, 64, 78, 87, 103, 121, 120, 101, 72, 92, 95, 98, 112, 100, 103, 99,
  ]
  private static let chrominanceTable: [Int] = [
    17, 18, 24, 47, 99, 99, 99, 99, 18, 21, 26, 66, 99, 99, 99, 99,
    24, 26, 56, 99, 99, 99, 99, 99, 47, 66, 99, 99, 99, 99, 99, 99,
    99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99,
    99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99,
  ]

  /// jpeg_set_quality (force_baseline).
  private static func quantTable(_ base: [Int], quality: Int) -> [Int] {
    let q = min(max(quality, 1), 100)
    let scale = q < 50 ? 5000 / q : 200 - q * 2
    return base.map { min(max(($0 * scale + 50) / 100, 1), 255) }
  }

  static func apply(_ image: RgbImage, quality: Int) -> RgbImage {
    let width = image.width
    let height = image.height
    guard width > 0, height > 0, image.pixels.count == width * height else { return image }

    let chromaW = (width + 1) / 2
    let chromaH = (height + 1) / 2
    // Planes are padded to whole 8x8 blocks by repeating the last column / row.
    let yW = roundUp8(width)
    let yH = roundUp8(height)
    let cW = roundUp8(chromaW)
    let cH = roundUp8(chromaH)

    var luma = [UInt8](repeating: 0, count: yW * yH)
    var cb = [UInt8](repeating: 0, count: cW * cH)
    var cr = [UInt8](repeating: 0, count: cW * cH)

    image.pixels.withUnsafeBufferPointer { src in
      for y in 0..<yH {
        let row = min(y, height - 1) * width
        for x in 0..<yW {
          let p = src[row + min(x, width - 1)]
          let r = Int((p >> 16) & 0xFF)
          let g = Int((p >> 8) & 0xFF)
          let b = Int(p & 0xFF)
          luma[y * yW + x] = UInt8((19595 * r + 38470 * g + 7471 * b + 32768) >> 16)
        }
      }
      // h2v2 downsampling: average of 2x2 with libjpeg's alternating 1, 2 bias.
      for y in 0..<cH {
        let top = min(y, chromaH - 1) * 2
        let row0 = min(top, height - 1) * width
        let row1 = min(top + 1, height - 1) * width
        for x in 0..<cW {
          let col0 = min(x * 2, width - 1)
          let col1 = min(x * 2 + 1, width - 1)
          var sumB = 1 + (x & 1)
          var sumR = sumB
          for i in 0..<4 {
            let p = src[(i < 2 ? row0 : row1) + ((i & 1) == 0 ? col0 : col1)]
            let r = Int((p >> 16) & 0xFF)
            let g = Int((p >> 8) & 0xFF)
            let b = Int(p & 0xFF)
            sumB += (-11059 * r - 21709 * g + 32768 * b + 8421375) >> 16
            sumR += (32768 * r - 27439 * g - 5329 * b + 8421375) >> 16
          }
          cb[y * cW + x] = UInt8(sumB >> 2)
          cr[y * cW + x] = UInt8(sumR >> 2)
        }
      }
    }

    let lumaTable = quantTable(luminanceTable, quality: quality)
    let chromaTable = quantTable(chrominanceTable, quality: quality)
    quantisePlane(&luma, width: yW, height: yH, table: lumaTable)
    quantisePlane(&cb, width: cW, height: cH, table: chromaTable)
    quantisePlane(&cr, width: cW, height: cH, table: chromaTable)

    var out = [UInt32](repeating: 0, count: width * height)
    var rowB = [Int](repeating: 0, count: chromaW * 2)
    var rowR = [Int](repeating: 0, count: chromaW * 2)
    for y in 0..<height {
      upsampleRow(cb, planeWidth: cW, chromaW: chromaW, chromaH: chromaH, y: y, into: &rowB)
      upsampleRow(cr, planeWidth: cW, chromaW: chromaW, chromaH: chromaH, y: y, into: &rowR)
      for x in 0..<width {
        let l = Int(luma[y * yW + x])
        let u = rowB[x] - 128
        let v = rowR[x] - 128
        let r = clamp(l + ((91881 * v + 32768) >> 16))
        let g = clamp(l + ((-22554 * u - 46802 * v + 32768) >> 16))
        let b = clamp(l + ((116130 * u + 32768) >> 16))
        out[y * width + x] = (UInt32(r) << 16) | (UInt32(g) << 8) | UInt32(b)
      }
    }
    return RgbImage(width: width, height: height, pixels: out)
  }

  @inline(__always)
  private static func roundUp8(_ v: Int) -> Int { (v + 7) & ~7 }

  @inline(__always)
  private static func clamp(_ v: Int) -> Int { v < 0 ? 0 : (v > 255 ? 255 : v) }

  /// Right shift with rounding (libjpeg DESCALE).
  @inline(__always)
  private static func descale(_ v: Int, _ n: Int) -> Int { (v + (1 << (n - 1))) >> n }

  /// h2v2_fancy_upsample: triangle filter, 3/4 nearer and 1/4 further sample on each axis.
  private static func upsampleRow(
    _ plane: [UInt8], planeWidth: Int, chromaW: Int, chromaH: Int, y: Int, into out: inout [Int]
  ) {
    let near = y / 2
    if chromaW <= 2 { // libjpeg replicates instead of filtering very narrow images
      for x in 0..<(chromaW * 2) { out[x] = Int(plane[near * planeWidth + x / 2]) }
      return
    }
    let far = (y & 1) == 1 ? min(near + 1, chromaH - 1) : max(near - 1, 0)
    let nearRow = near * planeWidth
    let farRow = far * planeWidth
    var last = 0
    var current = Int(plane[nearRow]) * 3 + Int(plane[farRow])
    for x in 0..<chromaW {
      let isLast = x == chromaW - 1
      let next = isLast ? 0 : Int(plane[nearRow + x + 1]) * 3 + Int(plane[farRow + x + 1])
      out[x * 2] = x == 0 ? (current * 4 + 8) >> 4 : (current * 3 + last + 8) >> 4
      out[x * 2 + 1] = isLast ? (current * 4 + 7) >> 4 : (current * 3 + next + 7) >> 4
      last = current
      current = next
    }
  }

  /// FDCT -> quantise -> dequantise -> IDCT for every 8x8 block of one plane.
  private static func quantisePlane(_ plane: inout [UInt8], width: Int, height: Int, table: [Int]) {
    var block = [Int](repeating: 0, count: 64)
    plane.withUnsafeMutableBufferPointer { samples in
      block.withUnsafeMutableBufferPointer { b in
        table.withUnsafeBufferPointer { q in
          for top in stride(from: 0, to: height, by: 8) {
            for left in stride(from: 0, to: width, by: 8) {
              for y in 0..<8 {
                let row = (top + y) * width + left
                for x in 0..<8 { b[y * 8 + x] = Int(samples[row + x]) - 128 }
              }
              forwardDct(b, step: 1, next: 8, columns: false)
              forwardDct(b, step: 8, next: 1, columns: true)
              for i in 0..<64 {
                let divisor = q[i] * 8 // the forward DCT output is scaled up by 8
                let value = b[i]
                let level = (abs(value) + divisor / 2) / divisor
                b[i] = (value < 0 ? -level : level) * q[i]
              }
              inverseDct(b, step: 8, next: 1, shift: 11)
              inverseDct(b, step: 1, next: 8, shift: 18)
              for y in 0..<8 {
                let row = (top + y) * width + left
                for x in 0..<8 { samples[row + x] = UInt8(clamp(b[y * 8 + x] + 128)) }
              }
            }
          }
        }
      }
    }
  }

  /// One pass of jpeg_fdct_islow (13-bit constants, 2 extra bits kept after the row pass).
  private static func forwardDct(_ b: UnsafeMutableBufferPointer<Int>, step s: Int, next: Int, columns: Bool) {
    let shift = columns ? 15 : 11
    for i in 0..<8 {
      let o = i * next
      let t0 = b[o] + b[o + 7 * s]
      let t7 = b[o] - b[o + 7 * s]
      let t1 = b[o + s] + b[o + 6 * s]
      let t6 = b[o + s] - b[o + 6 * s]
      let t2 = b[o + 2 * s] + b[o + 5 * s]
      let t5 = b[o + 2 * s] - b[o + 5 * s]
      let t3 = b[o + 3 * s] + b[o + 4 * s]
      let t4 = b[o + 3 * s] - b[o + 4 * s]

      let t10 = t0 + t3
      let t13 = t0 - t3
      let t11 = t1 + t2
      let t12 = t1 - t2
      b[o] = columns ? descale(t10 + t11, 2) : (t10 + t11) << 2
      b[o + 4 * s] = columns ? descale(t10 - t11, 2) : (t10 - t11) << 2
      let e = (t12 + t13) * 4433
      b[o + 2 * s] = descale(e + t13 * 6270, shift)
      b[o + 6 * s] = descale(e - t12 * 15137, shift)

      let z5 = (t4 + t6 + t5 + t7) * 9633
      let z1 = (t4 + t7) * -7373
      let z2 = (t5 + t6) * -20995
      let z3 = (t4 + t6) * -16069 + z5
      let z4 = (t5 + t7) * -3196 + z5
      b[o + 7 * s] = descale(t4 * 2446 + z1 + z3, shift)
      b[o + 5 * s] = descale(t5 * 16819 + z2 + z4, shift)
      b[o + 3 * s] = descale(t6 * 25172 + z2 + z3, shift)
      b[o + s] = descale(t7 * 12299 + z1 + z4, shift)
    }
  }

  /// One pass of jpeg_idct_islow.
  private static func inverseDct(_ b: UnsafeMutableBufferPointer<Int>, step s: Int, next: Int, shift: Int) {
    for i in 0..<8 {
      let o = i * next
      let e = (b[o + 2 * s] + b[o + 6 * s]) * 4433
      let t2 = e - b[o + 6 * s] * 15137
      let t3 = e + b[o + 2 * s] * 6270
      let t0 = (b[o] + b[o + 4 * s]) << 13
      let t1 = (b[o] - b[o + 4 * s]) << 13
      let t10 = t0 + t3
      let t13 = t0 - t3
      let t11 = t1 + t2
      let t12 = t1 - t2

      let c7 = b[o + 7 * s]
      let c5 = b[o + 5 * s]
      let c3 = b[o + 3 * s]
      let c1 = b[o + s]
      let z5 = (c7 + c3 + c5 + c1) * 9633
      let z1 = (c7 + c1) * -7373
      let z2 = (c5 + c3) * -20995
      let z3 = (c7 + c3) * -16069 + z5
      let z4 = (c5 + c1) * -3196 + z5
      let a0 = c7 * 2446 + z1 + z3
      let a1 = c5 * 16819 + z2 + z4
      let a2 = c3 * 25172 + z2 + z3
      let a3 = c1 * 12299 + z1 + z4

      b[o] = descale(t10 + a3, shift)
      b[o + 7 * s] = descale(t10 - a3, shift)
      b[o + s] = descale(t11 + a2, shift)
      b[o + 6 * s] = descale(t11 - a2, shift)
      b[o + 2 * s] = descale(t12 + a1, shift)
      b[o + 5 * s] = descale(t12 - a1, shift)
      b[o + 3 * s] = descale(t13 + a0, shift)
      b[o + 4 * s] = descale(t13 - a0, shift)
    }
  }
}
