import ExpoModulesCore
import Foundation

/// runImageModel options (see ImageModelOptions in OndeviceAiModule.kt):
/// `{size, auto: true}` = ultralytics rect letterbox (server parity, runs signature h{H}_w{W});
/// `{height, width}` = exact-shape letterbox; `{size}` = legacy square letterbox.
struct ImageModelOptions: Record {
  /// Model image size (640, or 768 for the cat eye-disease model).
  @Field var size: Int = 640
  /// Explicit input height/width (both > 0 selects the exact-shape letterbox).
  @Field var height: Int = 0
  @Field var width: Int = 0
  /// ultralytics `auto=True`: pad the short side only to a multiple of `stride`.
  @Field var auto: Bool = false
  @Field var stride: Int = 32
  /// Server IMAGE_MAX_DIM cap before letterboxing (0 = off).
  @Field var maxDim: Int = 640
  /// Server JPEG round-trip quality (0 = off).
  @Field var jpegQuality: Int = 90
}

struct AudioOptions: Record {
  @Field var sampleRate: Int = 16000
  /// Keep only the first N seconds (0 = no limit), like librosa.load(duration=N).
  @Field var maxSeconds: Double = 0
}

struct PdfOptions: Record {
  @Field var maxPages: Int = 10
  @Field var dpi: Double = 200
  @Field var maxDim: Double = 2400
  @Field var minAlnum: Int = 40
}

/// One multi-threaded inference at a time, process-wide (see ComputeGate in Scheduling.kt: two
/// XNNPACK inferences of 4 threads each on a 4-core CPU were >10x slower than back to back).
/// Lock order: a model's own lock first, then this one.
enum ComputeGate {
  private static let lock = NSLock()

  static func run<T>(_ body: () throws -> T) rethrows -> T {
    lock.lock()
    defer { lock.unlock() }
    return try body()
  }
}

/// Expo module "OndeviceAi" (iOS): TFLite inference (TensorFlowLiteSwift, CPU/XNNPACK), audio
/// decoding (AVFoundation), text recognition (ML Kit) and PDF page analysis (PDFKit).
///
/// Async functions default to one serial queue shared by every Expo module; inference can take
/// seconds, so all functions run on this module's own concurrent queue. Each interpreter is
/// serialised by its own lock.
///
/// Float tensors/audio are returned as `Data`, which reaches JS as a Uint8Array over the same
/// bytes; the JS wrapper views it as a Float32Array.
public class OndeviceAiModule: Module {
  private let workQueue = DispatchQueue(label: "expo.modules.ondeviceai.work", qos: .userInitiated, attributes: .concurrent)
  private let models = ModelRegistry(threadCount: 4)

  /// Safety cap when the caller passes no maxSeconds (the server itself uses 30 s).
  private static let defaultMaxAudioSeconds = 600.0

  public func definition() -> ModuleDefinition {
    Name("OndeviceAi")

    // Feature flags for the JS layer (see OndeviceAiModule.kt).
    // iOS (not compiled in this repo's CI): no "warmUp" / "sharedImageDecode" yet; the JS layer
    // skips those steps when a capability is missing.
    Function("capabilities") { () -> [String] in
      ["rectLetterbox", "multiShapeModels", "unloadModel", "runModelBatch", "fileStamp"]
    }

    // "size:mtimeMs" of a local file (identity of its current content), nil otherwise.
    Function("fileStamp") { (uri: String) -> String? in
      guard let url = FileUris.fileURL(uri),
            let attributes = try? FileManager.default.attributesOfItem(atPath: url.path),
            (attributes[.type] as? FileAttributeType) == .typeRegular,
            let size = (attributes[.size] as? NSNumber)?.int64Value,
            let modified = attributes[.modificationDate] as? Date else {
        return nil
      }
      return "\(size):\(Int64((modified.timeIntervalSince1970 * 1000).rounded(.down)))"
    }

    AsyncFunction("loadModel") { (uri: String) throws -> String in
      try self.models.load(uri)
    }
    .runOnQueue(workQueue)

    AsyncFunction("unloadModel") { (handle: String) -> Bool in
      self.models.unload(handle)
    }
    .runOnQueue(workQueue)

    AsyncFunction("runImageModel") { (handle: String, imageUri: String, options: ImageModelOptions) throws -> [String: Any] in
      try self.runImageModel(handle: handle, imageUri: imageUri, options: options)
    }
    .runOnQueue(workQueue)

    // `input` is the raw bytes of a Float32Array (the JS wrapper passes a Uint8Array view).
    AsyncFunction("runModel") { (handle: String, input: Data, inputShape: [Int]) throws -> [String: Any] in
      try self.runModel(handle: handle, input: input, inputShape: inputShape)
    }
    .runOnQueue(workQueue)

    // `count` inputs of `inputShape` packed back to back: one runModel() per item, one bridge trip.
    AsyncFunction("runModelBatch") { (handle: String, input: Data, inputShape: [Int], count: Int) throws -> [String: Any] in
      try self.runModelBatch(handle: handle, input: input, inputShape: inputShape, count: count)
    }
    .runOnQueue(workQueue)

    AsyncFunction("decodeAudio") { (uri: String, options: AudioOptions) throws -> [String: Any] in
      guard (1000...192_000).contains(options.sampleRate) else {
        throw OndeviceAiError(ErrorCodes.audioDecode, "Invalid target sample rate \(options.sampleRate).")
      }
      let started = Date()
      let maxSeconds = options.maxSeconds > 0 ? options.maxSeconds : Self.defaultMaxAudioSeconds
      let result = try AudioDecoder.decode(uri, targetRate: options.sampleRate, maxSeconds: maxSeconds)
      return [
        "samples": result.samples.withUnsafeBufferPointer { Data(buffer: $0) },
        "sampleRate": options.sampleRate,
        "sourceSampleRate": result.sourceSampleRate,
        "channels": result.channels,
        "timings": ["decodeMs": Date().timeIntervalSince(started) * 1000],
      ]
    }
    .runOnQueue(workQueue)

    AsyncFunction("recognizeText") { (uri: String) throws -> [String: Any] in
      try DocumentTextRecognizer.recognize(uri)
    }
    .runOnQueue(workQueue)

    AsyncFunction("analyzePdf") { (uri: String, options: PdfOptions) throws -> [String: Any] in
      try PdfAnalyzer.analyze(
        uri,
        options: PdfAnalyzer.Options(maxPages: options.maxPages, dpi: options.dpi, maxDim: options.maxDim, minAlnum: options.minAlnum)
      )
    }
    .runOnQueue(workQueue)

    OnDestroy {
      self.models.removeAll()
    }
  }

  private func runImageModel(handle: String, imageUri: String, options: ImageModelOptions) throws -> [String: Any] {
    let model = try models.get(handle)
    let size = options.size
    let explicit = options.height > 0 && options.width > 0
    guard (32...4096).contains(size), (1...1024).contains(options.stride),
          !explicit || (options.height <= 4096 && options.width <= 4096) else {
      throw OndeviceAiError(ErrorCodes.model, "Invalid model input size \(size) (\(options.height)x\(options.width)).")
    }

    let started = Date()
    let (image, probe) = try ImagePipeline.prepareForDetector(imageUri, maxDim: options.maxDim, jpegQuality: options.jpegQuality)
    let decoded = Date()
    var plan = explicit
      ? ImagePipeline.planLetterbox(width: image.width, height: image.height, targetHeight: options.height, targetWidth: options.width, auto: false, stride: options.stride)
      : ImagePipeline.planLetterbox(width: image.width, height: image.height, targetHeight: size, targetWidth: size, auto: options.auto, stride: options.stride)
    var mode = explicit ? "exact" : (options.auto ? "rect" : "square")
    var signature: String? = nil
    if model.isMultiShape {
      signature = plan.signatureKey
      guard model.signatures[plan.signatureKey] != nil else {
        throw OndeviceAiError(ErrorCodes.model, "Model has no input shape \(plan.inputHeight)x\(plan.inputWidth) (signature \(plan.signatureKey)).")
      }
    } else {
      let expected = try models.inputShape(model)
      guard expected.count == 4, expected[3] == 3 else {
        throw OndeviceAiError(ErrorCodes.model, "Model expects input \(expected), not an NHWC RGB image.")
      }
      if expected[1] != plan.inputHeight || expected[2] != plan.inputWidth {
        if options.auto && !explicit && expected[1] == expected[2] {
          // Older single-shape (square) model file: fall back to its square letterbox.
          plan = ImagePipeline.planLetterbox(width: image.width, height: image.height, targetHeight: expected[1], targetWidth: expected[2], auto: false, stride: options.stride)
          mode = "square-fallback"
        } else {
          throw OndeviceAiError(ErrorCodes.model, "Model expects input \(expected), not [1, \(plan.inputHeight), \(plan.inputWidth), 3].")
        }
      }
    }
    let input = ImagePipeline.letterbox(image, plan: plan)
    let letterboxed = Date()
    let output = try model.withLock {
      try ComputeGate.run {
        try models.runLocked(model, input: input, inputShape: nil, outputIndices: [0], signature: signature)[0]
      }
    }
    let finished = Date()

    // The letterbox was computed on the capped image; fold the cap scale into the ratio so that
    // original_px = (input_px - pad) / ratio.
    let capScale = Double(max(image.width, image.height)) / Double(max(probe.width, probe.height))
    return [
      "output": output.data,
      "shape": output.shape,
      "ratio": plan.ratio * capScale,
      "padX": plan.padLeft,
      "padY": plan.padTop,
      "width": probe.width,
      "height": probe.height,
      "inputSize": size,
      "inputWidth": plan.inputWidth,
      "inputHeight": plan.inputHeight,
      "resizedWidth": plan.resizedWidth,
      "resizedHeight": plan.resizedHeight,
      "preparedWidth": image.width,
      "preparedHeight": image.height,
      "letterbox": mode,
      "signature": plan.signatureKey,
      "timings": [
        "decodeMs": decoded.timeIntervalSince(started) * 1000,
        "letterboxMs": letterboxed.timeIntervalSince(decoded) * 1000,
        "inferenceMs": finished.timeIntervalSince(letterboxed) * 1000,
      ],
    ]
  }

  /// Number of values in a tensor of `shape`, or nil when the shape is empty, has a dimension < 1 or
  /// is larger than any input this app sends (2^28 values = 1 GB).
  ///
  /// The size is bounded before each step, so the product cannot overflow and `&*` is safe. Keep it
  /// that way: with a checked `*` starting from 1, the emulated CPU of the iOS test device (QEMU)
  /// reports an overflow for 1 x 15600 and the app traps. Real devices are not affected.
  private static func elementCount(_ shape: [Int]) -> Int? {
    let limit = 1 << 28
    guard let first = shape.first, (1...limit).contains(first) else { return nil }
    var count = first
    for dim in shape.dropFirst() {
      guard dim > 0, dim <= limit / count else { return nil }
      count = count &* dim
    }
    return count
  }

  private func runModel(handle: String, input: Data, inputShape: [Int]) throws -> [String: Any] {
    let model = try models.get(handle)
    guard let count = Self.elementCount(inputShape), count * 4 == input.count else {
      throw OndeviceAiError(ErrorCodes.model, "Input of \(input.count / 4) values does not match shape \(inputShape).")
    }
    let started = Date()
    let outputs = try model.withLock {
      try ComputeGate.run { try models.runLocked(model, input: input, inputShape: inputShape) }
    }
    return [
      "outputs": outputs.map { ["data": $0.data, "shape": $0.shape] as [String: Any] },
      "timings": ["inferenceMs": Date().timeIntervalSince(started) * 1000],
    ]
  }

  private func runModelBatch(handle: String, input: Data, inputShape: [Int], count: Int) throws -> [String: Any] {
    let model = try models.get(handle)
    guard let perItem = Self.elementCount(inputShape), (1...4096).contains(count),
          perItem * 4 * count == input.count else {
      throw OndeviceAiError(ErrorCodes.model, "Input of \(input.count / 4) values does not match \(count) x \(inputShape).")
    }
    let itemBytes = perItem * 4
    let started = Date()
    var packed: [Data] = []
    var shapes: [[Int]] = []
    // Explicit `-> Void`: multi-statement closures passed to the generic withLock/run.
    try model.withLock { () throws -> Void in
      try ComputeGate.run { () throws -> Void in
        for i in 0..<count {
          // A standalone copy per item: exactly what a separate runModel() call receives.
          let item = Data(input[(input.startIndex + i * itemBytes)..<(input.startIndex + (i + 1) * itemBytes)])
          let outputs = try models.runLocked(model, input: item, inputShape: inputShape)
          if i == 0 {
            shapes = outputs.map { $0.shape }
            packed = outputs.map { output in
              var data = Data()
              data.reserveCapacity(output.data.count * count)
              return data
            }
          }
          guard outputs.count == packed.count else {
            throw OndeviceAiError(ErrorCodes.model, "Model returned \(outputs.count) outputs for item \(i), \(packed.count) before.")
          }
          for (o, output) in outputs.enumerated() {
            guard output.shape == shapes[o] else {
              throw OndeviceAiError(ErrorCodes.model, "Output \(o) changed shape at item \(i).")
            }
            packed[o].append(output.data)
          }
        }
      }
    }
    return [
      "outputs": packed.enumerated().map { ["data": $0.element, "shape": shapes[$0.offset]] as [String: Any] },
      "count": count,
      "timings": ["inferenceMs": Date().timeIntervalSince(started) * 1000],
    ]
  }
}
