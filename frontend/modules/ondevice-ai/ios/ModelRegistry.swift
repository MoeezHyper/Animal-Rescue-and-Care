import Foundation
import TensorFlowLite

/// Minimal reader of the TFLite flatbuffer header (schema.fbs: table Model / SignatureDef) and the
/// patch that turns a multi-shape model into a single-subgraph one. Same logic as Android's
/// `TfliteFlatbuffer` (ModelRegistry.kt) and the Python reference
/// `ai-services/mobile_export/yolo_shapes.single_signature_view`.
///
/// Why: the multi-shape YOLO files hold one subgraph + SignatureDef (`h{H}_w{W}`) per letterbox
/// shape, sharing the weight buffers. TFLite applies the XNNPACK delegate to EVERY subgraph when
/// an interpreter is created (packing the weights once per shape: ~1.9 GB for 39 shapes), so an
/// interpreter is only ever built on a patched copy whose `subgraphs` vector holds the wanted
/// subgraph and whose `signature_defs` is empty.
enum TfliteFlatbuffer {
  private static let modelSubgraphs = 2
  private static let modelSignatureDefs = 7
  private static let signatureKeyField = 2
  private static let signatureSubgraphIndexField = 4

  struct Header {
    let subgraphCount: Int
    /// (signature key, subgraph index) in file order.
    let signatures: [(key: String, subgraph: Int)]
  }

  private struct Reader {
    let bytes: UnsafeRawBufferPointer

    func u32(_ pos: Int) throws -> Int {
      guard pos >= 0, pos + 4 <= bytes.count else {
        throw OndeviceAiError(ErrorCodes.model, "Corrupt model file (offset \(pos) out of range).")
      }
      return Int(bytes[pos]) | Int(bytes[pos + 1]) << 8 | Int(bytes[pos + 2]) << 16 | Int(bytes[pos + 3]) << 24
    }

    func i32(_ pos: Int) throws -> Int {
      let value = try u32(pos)
      return value >= 0x8000_0000 ? value - 0x1_0000_0000 : value
    }

    func u16(_ pos: Int) throws -> Int {
      guard pos >= 0, pos + 2 <= bytes.count else {
        throw OndeviceAiError(ErrorCodes.model, "Corrupt model file (offset \(pos) out of range).")
      }
      return Int(bytes[pos]) | Int(bytes[pos + 1]) << 8
    }

    func root() throws -> Int {
      let root = try u32(0)
      guard root >= 8, root < bytes.count else {
        throw OndeviceAiError(ErrorCodes.model, "Corrupt model file (bad root offset).")
      }
      return root
    }

    /// Byte offset of field `id` inside `table`, or 0 when absent.
    func field(_ table: Int, _ id: Int) throws -> Int {
      let back = try i32(table)
      let vtable = table - back
      let vtableSize = try u16(vtable)
      let at = 4 + 2 * id
      if at + 2 > vtableSize { return 0 }
      return try u16(vtable + at)
    }

    /// (vector position, length) of a vector field, or nil when absent.
    func vector(_ table: Int, _ id: Int) throws -> (pos: Int, count: Int)? {
      let off = try field(table, id)
      if off == 0 { return nil }
      let rel = try u32(table + off)
      let vec = table + off + rel
      let count = try u32(vec)
      guard vec + 4 + 4 * count <= bytes.count else {
        throw OndeviceAiError(ErrorCodes.model, "Corrupt model file (bad vector).")
      }
      return (vec, count)
    }

    func element(_ vec: Int, _ i: Int) throws -> Int {
      let at = vec + 4 + 4 * i
      let rel = try u32(at)
      return at + rel
    }

    func string(_ pos: Int) throws -> String {
      let length = try u32(pos)
      guard pos + 4 + length <= bytes.count else {
        throw OndeviceAiError(ErrorCodes.model, "Corrupt model file (bad string).")
      }
      return String(decoding: UnsafeRawBufferPointer(rebasing: bytes[(pos + 4)..<(pos + 4 + length)]), as: UTF8.self)
    }
  }

  static func header(_ bytes: UnsafeRawBufferPointer) throws -> Header {
    let r = Reader(bytes: bytes)
    let root = try r.root()
    let subgraphCount = try r.vector(root, modelSubgraphs)?.count ?? 0
    var signatures: [(key: String, subgraph: Int)] = []
    if let sigVector = try r.vector(root, modelSignatureDefs) {
      for i in 0..<sigVector.count {
        let sig = try r.element(sigVector.pos, i)
        let keyOff = try r.field(sig, signatureKeyField)
        if keyOff == 0 { continue }
        let keyRel = try r.u32(sig + keyOff)
        let key = try r.string(sig + keyOff + keyRel)
        let indexOff = try r.field(sig, signatureSubgraphIndexField)
        var index = 0
        if indexOff != 0 {
          index = try r.u32(sig + indexOff)
        }
        signatures.append((key: key, subgraph: index))
      }
    }
    return Header(subgraphCount: subgraphCount, signatures: signatures)
  }

  /// The (offset, little-endian UInt32 value) writes that leave only subgraph `index`.
  static func selectSubgraphPatches(_ bytes: UnsafeRawBufferPointer, index: Int) throws -> [(offset: Int, value: UInt32)] {
    let r = Reader(bytes: bytes)
    let root = try r.root()
    guard let subgraphs = try r.vector(root, modelSubgraphs), index >= 0, index < subgraphs.count else {
      throw OndeviceAiError(ErrorCodes.model, "Model has no subgraph \(index).")
    }
    let vec = subgraphs.pos
    let target = try r.element(vec, index)
    var patches: [(offset: Int, value: UInt32)] = [
      (offset: vec + 4, value: UInt32(target - (vec + 4))),
      (offset: vec, value: 1),
    ]
    if let sigVector = try r.vector(root, modelSignatureDefs) {
      patches.append((offset: sigVector.pos, value: 0))
    }
    return patches
  }
}

/// Loads `.tflite` files into TensorFlow Lite interpreters and caches them by file path.
/// Interpreters are not thread-safe: every use of a model holds that model's lock.
///
/// Multi-shape models (several subgraphs with signatures `h{H}_w{W}`) get one interpreter per
/// signature, created on first use from a patched copy of the file (an APFS clone, so only the
/// patched block takes space). At most `maxViewsPerModel` are kept per model (LRU).
final class ModelRegistry {
  final class Model {
    let handle: String
    let key: String
    let url: URL
    let lock = NSLock()
    /// signature key -> subgraph index (empty for single-subgraph models), and the key order.
    let signatures: [String: Int]
    let signatureOrder: [String]
    let isMultiShape: Bool
    private var primary: Interpreter?
    private var views: [(key: String, interpreter: Interpreter, file: URL)] = [] // last = most recent
    private var closed = false
    fileprivate weak var registry: ModelRegistry?

    init(handle: String, key: String, url: URL, primary: Interpreter?, signatures: [(key: String, subgraph: Int)]) {
      self.handle = handle
      self.key = key
      self.url = url
      self.primary = primary
      self.isMultiShape = primary == nil
      self.signatures = Dictionary(signatures.map { ($0.key, $0.subgraph) }, uniquingKeysWith: { first, _ in first })
      self.signatureOrder = signatures.map { $0.key }
    }

    /// Runs `body` while holding the model lock.
    func withLock<T>(_ body: () throws -> T) rethrows -> T {
      lock.lock()
      defer { lock.unlock() }
      return try body()
    }

    /// The interpreter to run (model lock held): the model itself, or the one for `signature`
    /// (default: the first signature = the square shape) of a multi-shape model.
    func interpreter(for signature: String?) throws -> Interpreter {
      guard !closed else {
        throw OndeviceAiError(ErrorCodes.model, "Model '\(handle)' was unloaded.")
      }
      if let primary { return primary }
      guard let key = signature ?? signatureOrder.first, let index = signatures[key] else {
        throw OndeviceAiError(ErrorCodes.model, "Model '\(handle)' has no input shape '\(signature ?? "")'.")
      }
      if let i = views.firstIndex(where: { $0.key == key }) {
        let view = views.remove(at: i)
        views.append(view)
        return view.interpreter
      }
      guard let registry else {
        throw OndeviceAiError(ErrorCodes.model, "Model registry is gone.")
      }
      while views.count >= registry.maxViewsPerModel, !views.isEmpty {
        let evicted = views.removeFirst()
        try? FileManager.default.removeItem(at: evicted.file)
      }
      let file = try registry.makeView(of: url, handle: handle, key: key, subgraph: index)
      do {
        let interpreter = try ModelRegistry.makeInterpreterWithFallback(path: file.path, threads: registry.threadCount)
        views.append((key, interpreter, file))
        return interpreter
      } catch {
        try? FileManager.default.removeItem(at: file)
        throw error
      }
    }

    /// Releases the interpreters and deletes the patched copies (model lock held).
    func close() {
      if closed { return }
      closed = true
      primary = nil
      for view in views {
        try? FileManager.default.removeItem(at: view.file)
      }
      views.removeAll()
    }
  }

  struct Output {
    let data: Data
    let shape: [Int]
  }

  fileprivate let threadCount: Int
  fileprivate let maxViewsPerModel: Int
  private let lock = NSLock()
  private var byHandle: [String: Model] = [:]
  private var byKey: [String: Model] = [:]
  private var nextId = 1
  private let viewsDirectory: URL

  init(threadCount: Int, maxViewsPerModel: Int = 1) {
    self.threadCount = threadCount
    self.maxViewsPerModel = max(1, maxViewsPerModel)
    let caches = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first
      ?? URL(fileURLWithPath: NSTemporaryDirectory())
    viewsDirectory = caches.appendingPathComponent("ondevice-ai/model-views", isDirectory: true)
    // Patched copies from a previous run are stale (handles restart at 1).
    try? FileManager.default.removeItem(at: viewsDirectory)
  }

  /// Serialises loads (no duplicate interpreters for one path) without blocking get()/unload().
  private let loadLock = NSLock()

  func load(_ uri: String) throws -> String {
    loadLock.lock()
    defer { loadLock.unlock() }
    guard let url = FileUris.fileURL(uri) else {
      throw OndeviceAiError(ErrorCodes.model, "Unsupported model URI \(uri). Expected a file:// URI.")
    }
    let path = url.standardizedFileURL.path
    lock.lock()
    let existing = byKey[path]
    lock.unlock()
    if let existing {
      return existing.handle
    }
    guard FileManager.default.fileExists(atPath: path) else {
      throw OndeviceAiError(ErrorCodes.model, "Model file not found: \(path)")
    }
    let header: TfliteFlatbuffer.Header
    do {
      let data = try Data(contentsOf: URL(fileURLWithPath: path), options: .alwaysMapped)
      header = try data.withUnsafeBytes { try TfliteFlatbuffer.header($0) }
    } catch let error as OndeviceAiError {
      throw error
    } catch {
      throw OndeviceAiError(ErrorCodes.model, "Failed to read model \(url.lastPathComponent): \(error.localizedDescription)")
    }
    let multiShape = header.subgraphCount > 1
    if multiShape && header.signatures.isEmpty {
      throw OndeviceAiError(ErrorCodes.model, "Model \(url.lastPathComponent) has \(header.subgraphCount) subgraphs but no signatures.")
    }
    var primary: Interpreter?
    if !multiShape {
      do {
        primary = try Self.makeInterpreterWithFallback(path: path, threads: threadCount)
      } catch {
        throw OndeviceAiError(ErrorCodes.model, "Failed to load model \(url.lastPathComponent): \(error.localizedDescription)")
      }
    }
    lock.lock()
    defer { lock.unlock() }
    let handle = "model-\(nextId)"
    nextId += 1
    let model = Model(
      handle: handle, key: path, url: URL(fileURLWithPath: path), primary: primary,
      signatures: multiShape ? header.signatures : []
    )
    model.registry = self
    byHandle[handle] = model
    byKey[path] = model
    return handle
  }

  func get(_ handle: String) throws -> Model {
    lock.lock()
    defer { lock.unlock() }
    guard let model = byHandle[handle] else {
      throw OndeviceAiError(ErrorCodes.model, "Unknown model handle '\(handle)'. Call loadModel() first.")
    }
    return model
  }

  func unload(_ handle: String) -> Bool {
    lock.lock()
    let model = byHandle.removeValue(forKey: handle)
    if let model {
      byKey.removeValue(forKey: model.key)
    }
    lock.unlock()
    guard let model else {
      return false
    }
    // Waits for an in-flight call on this model; later calls fail with "was unloaded".
    model.withLock { model.close() }
    return true
  }

  func removeAll() {
    lock.lock()
    let models = Array(byHandle.values)
    byHandle.removeAll()
    byKey.removeAll()
    lock.unlock()
    for model in models {
      model.withLock { model.close() }
    }
  }

  /// A patched copy of `url` whose only subgraph is `subgraph`. `copyItem` clones on APFS, so
  /// only the rewritten header block takes extra space.
  fileprivate func makeView(of url: URL, handle: String, key: String, subgraph: Int) throws -> URL {
    try withErrorCode(ErrorCodes.model, "prepare model shape \(key)") {
      try FileManager.default.createDirectory(at: viewsDirectory, withIntermediateDirectories: true)
      let file = viewsDirectory.appendingPathComponent("\(handle)-\(key).tflite")
      try? FileManager.default.removeItem(at: file)
      let data = try Data(contentsOf: url, options: .alwaysMapped)
      let patches = try data.withUnsafeBytes { try TfliteFlatbuffer.selectSubgraphPatches($0, index: subgraph) }
      try FileManager.default.copyItem(at: url, to: file)
      do {
        let writer = try FileHandle(forWritingTo: file)
        defer { try? writer.close() }
        for patch in patches {
          let v = patch.value
          let bytes = Data([UInt8(v & 0xFF), UInt8((v >> 8) & 0xFF), UInt8((v >> 16) & 0xFF), UInt8((v >> 24) & 0xFF)])
          try writer.seek(toOffset: UInt64(patch.offset))
          try writer.write(contentsOf: bytes)
        }
      } catch {
        try? FileManager.default.removeItem(at: file)
        throw error
      }
      return file
    }
  }

  fileprivate static func makeInterpreterWithFallback(path: String, threads: Int) throws -> Interpreter {
    do {
      return try makeInterpreter(path: path, threads: threads, xnnpack: true)
    } catch {
      // Retry without XNNPACK in case the delegate rejects part of the graph.
      return try makeInterpreter(path: path, threads: threads, xnnpack: false)
    }
  }

  private static func makeInterpreter(path: String, threads: Int, xnnpack: Bool) throws -> Interpreter {
    var options = Interpreter.Options()
    options.threadCount = threads
    options.isXNNPackEnabled = xnnpack
    let interpreter = try Interpreter(modelPath: path, options: options)
    try interpreter.allocateTensors()
    return interpreter
  }

  /// Input tensor 0 shape of the interpreter `signature` selects (for validation before preprocessing).
  func inputShape(_ model: Model, signature: String? = nil) throws -> [Int] {
    try model.withLock {
      let interpreter = try model.interpreter(for: signature)
      return try withErrorCode(ErrorCodes.model, "read the model input") { try interpreter.input(at: 0).shape.dimensions }
    }
  }

  /// Runs `model` on one float32 input (resizing the input first when `inputShape` differs).
  /// `signature` picks the shape of a multi-shape model. Must be called while holding `model.lock`.
  func runLocked(_ model: Model, input: Data, inputShape: [Int]?, outputIndices: [Int]? = nil, signature: String? = nil) throws -> [Output] {
    let interpreter = try model.interpreter(for: signature)
    guard interpreter.inputTensorCount == 1 else {
      throw OndeviceAiError(ErrorCodes.model, "Only single-input models are supported (got \(interpreter.inputTensorCount)).")
    }
    return try withErrorCode(ErrorCodes.model, "run the model") {
      if let inputShape {
        let current = try interpreter.input(at: 0).shape.dimensions
        if current != inputShape {
          try interpreter.resizeInput(at: 0, to: Tensor.Shape(inputShape))
          try interpreter.allocateTensors()
        }
      }
      let tensor = try interpreter.input(at: 0)
      guard tensor.dataType == .float32 else {
        throw OndeviceAiError(ErrorCodes.model, "Model input must be float32 (got \(tensor.dataType)).")
      }
      guard tensor.data.count == input.count else {
        throw OndeviceAiError(
          ErrorCodes.model,
          "Input has \(input.count / 4) values but the model expects \(tensor.data.count / 4) (shape \(tensor.shape.dimensions))."
        )
      }
      try interpreter.copy(input, toInputAt: 0)
      try interpreter.invoke()
      let indices = outputIndices ?? Array(0..<interpreter.outputTensorCount)
      return try indices.map { index in
        let output = try interpreter.output(at: index)
        guard output.dataType == .float32 else {
          throw OndeviceAiError(ErrorCodes.model, "Model output \(index) must be float32 (got \(output.dataType)).")
        }
        return Output(data: output.data, shape: output.shape.dimensions)
      }
    }
  }
}
