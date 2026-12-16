package expo.modules.ondeviceai

import android.content.Context
import android.util.Log
import org.tensorflow.lite.DataType
import org.tensorflow.lite.Interpreter
import java.io.File
import java.io.FileInputStream
import java.io.RandomAccessFile
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.nio.channels.FileChannel

/** One float32 output tensor copied out of the interpreter. */
internal class TensorOutput(val data: ByteBuffer, val shape: IntArray)

/**
 * Minimal reader/patcher for the TFLite flatbuffer header (schema.fbs: table Model / SignatureDef).
 *
 * The multi-shape YOLO files (ai-services/mobile_export/yolo_shapes.py) hold one subgraph +
 * SignatureDef per letterbox shape, all sharing the same weight buffers. LiteRT applies the
 * XNNPACK delegate to EVERY subgraph when an interpreter is created, which would pack the weights
 * once per shape (~1.9 GB for 39 shapes, measured on the host). So the registry never builds an
 * interpreter on the whole file: [selectSubgraph] patches a private (copy-on-write) mapping so the
 * model's `subgraphs` vector holds only the wanted subgraph and `signature_defs` is empty. The
 * result is a plain single-subgraph model; nothing else moves and the weight pages stay shared
 * with the page cache. Python reference + byte-exact JVM test: yolo_shapes.single_signature_view.
 */
internal object TfliteFlatbuffer {
  private const val MODEL_SUBGRAPHS = 2
  private const val MODEL_SIGNATURE_DEFS = 7
  private const val SIGNATURE_KEY = 2
  private const val SIGNATURE_SUBGRAPH_INDEX = 4

  private class Reader(val buf: ByteBuffer) {
    private val limit = buf.limit()

    fun u32(pos: Int): Int {
      check(pos >= 0 && pos.toLong() + 4 <= limit) { "offset $pos out of range" }
      return buf.getInt(pos)
    }

    private fun u16(pos: Int): Int {
      check(pos >= 0 && pos.toLong() + 2 <= limit) { "offset $pos out of range" }
      return buf.getShort(pos).toInt() and 0xFFFF
    }

    fun root(): Int = u32(0).also { check(it in 8 until limit) { "bad root offset" } }

    /** Byte offset of field [id] inside [table], or 0 when the field is absent. */
    fun field(table: Int, id: Int): Int {
      val vtable = table - u32(table)
      val vtableSize = u16(vtable)
      val at = 4 + 2 * id
      return if (at + 2 <= vtableSize) u16(vtable + at) else 0
    }

    /** (vector position, length) of a vector field, or null when absent. */
    fun vector(table: Int, id: Int): Pair<Int, Int>? {
      val off = field(table, id)
      if (off == 0) return null
      val vec = table + off + u32(table + off)
      val length = u32(vec)
      check(length >= 0 && vec.toLong() + 4 + 4L * length <= limit) { "bad vector" }
      return vec to length
    }

    /** Table referenced by element [i] of an offset vector. */
    fun element(vec: Int, i: Int): Int {
      val at = vec + 4 + 4 * i
      return at + u32(at)
    }

    fun string(pos: Int): String {
      val length = u32(pos)
      check(length >= 0 && pos.toLong() + 4 + length <= limit) { "bad string" }
      val bytes = ByteArray(length)
      for (i in 0 until length) bytes[i] = buf.get(pos + 4 + i)
      return String(bytes, Charsets.UTF_8)
    }
  }

  private fun reader(buf: ByteBuffer) = Reader(buf.duplicate().order(ByteOrder.LITTLE_ENDIAN))

  /** Number of subgraphs in the model. */
  fun subgraphCount(buf: ByteBuffer): Int {
    val r = reader(buf)
    return r.vector(r.root(), MODEL_SUBGRAPHS)?.second ?: 0
  }

  /** signature key -> subgraph index, in file order. */
  fun signatures(buf: ByteBuffer): LinkedHashMap<String, Int> {
    val r = reader(buf)
    val out = LinkedHashMap<String, Int>()
    val (vec, n) = r.vector(r.root(), MODEL_SIGNATURE_DEFS) ?: return out
    for (i in 0 until n) {
      val sig = r.element(vec, i)
      val keyOff = r.field(sig, SIGNATURE_KEY)
      if (keyOff == 0) continue
      val key = r.string(sig + keyOff + r.u32(sig + keyOff))
      val indexOff = r.field(sig, SIGNATURE_SUBGRAPH_INDEX)
      out[key] = if (indexOff == 0) 0 else r.u32(sig + indexOff)
    }
    return out
  }

  /** Patches [buf] in place into a model whose only subgraph is [index] (and no signatures). */
  fun selectSubgraph(buf: ByteBuffer, index: Int) {
    val r = reader(buf)
    val root = r.root()
    val (vec, n) = r.vector(root, MODEL_SUBGRAPHS) ?: error("model has no subgraphs")
    check(index in 0 until n) { "subgraph $index out of range (0..${n - 1})" }
    val target = r.element(vec, index)
    val w = buf.duplicate().order(ByteOrder.LITTLE_ENDIAN)
    w.putInt(vec + 4, target - (vec + 4))
    w.putInt(vec, 1)
    r.vector(root, MODEL_SIGNATURE_DEFS)?.let { (sigVec, _) -> w.putInt(sigVec, 0) }
  }
}

/**
 * Loads `.tflite` files into LiteRT interpreters and caches them by file path.
 *
 * Interpreters are not thread-safe, so every invocation of a given model holds that model's lock;
 * different models can run in parallel on the module's worker threads.
 *
 * Multi-shape models (several subgraphs with signatures `h{H}_w{W}`) get one interpreter per
 * signature, created on first use from a patched private mapping (see [TfliteFlatbuffer]). Each
 * interpreter holds its own packed weights + activation arena (~100-150 MB for a 640 YOLOv8s), so
 * at most [maxViewsPerModel] of them are kept per model (least recently used is closed first).
 */
internal class ModelRegistry(private val numThreads: Int, private val maxViewsPerModel: Int = 1) {
  internal class Model(
    val handle: String,
    val key: String,
    private val file: File,
    private val tempFile: File?,
    /** signature key -> subgraph index (empty for ordinary single-subgraph models). */
    val signatures: Map<String, Int>,
    private var primary: Interpreter?,
    // Kept referenced for the interpreter's lifetime (LiteRT reads weights from this mapping).
    @Suppress("unused") private val primaryBuffer: ByteBuffer?,
    private val maxViews: Int,
    private val factory: (ByteBuffer) -> Interpreter
  ) {
    /** Serialises use of the interpreters. */
    val lock = Any()

    /** Reusable input buffer for image models (guarded by [lock]). */
    var imageInput: ByteBuffer? = null

    /** Set by [close] (guarded by [lock]); a call that raced with unloadModel() fails cleanly. */
    private var closed = false

    /** signature -> (interpreter, its patched mapping), in access order (guarded by [lock]). */
    private val views = LinkedHashMap<String, Pair<Interpreter, ByteBuffer>>(4, 0.75f, true)

    val isMultiShape: Boolean = primary == null

    fun ensureOpen() {
      if (closed) {
        throw OndeviceAiException(ErrorCodes.MODEL, "Model '$handle' was unloaded.")
      }
    }

    /**
     * The interpreter to run: the model itself for single-subgraph files, else the one for
     * [signature] (default: the first signature = the square shape). Caller holds [lock].
     */
    fun interpreterFor(signature: String?): Interpreter {
      ensureOpen()
      primary?.let { return it }
      val key = signature ?: signatures.keys.first()
      views[key]?.let { return it.first }
      val index = signatures[key]
        ?: throw OndeviceAiException(ErrorCodes.MODEL, "Model '$handle' has no input shape '$key'.")
      while (views.size >= maxViews && views.isNotEmpty()) {
        val eldest = views.entries.iterator().next()
        views.remove(eldest.key)
        runCatching { eldest.value.first.close() }
      }
      val buffer = withErrorCode(ErrorCodes.MODEL, "map model file") { mapPrivate(file) }
      withErrorCode(ErrorCodes.MODEL, "select model shape $key") { TfliteFlatbuffer.selectSubgraph(buffer, index) }
      val interpreter = withErrorCode(ErrorCodes.MODEL, "load model shape $key") { factory(buffer) }
      views[key] = interpreter to buffer
      return interpreter
    }

    /** Signatures that currently have a live interpreter (diagnostics). */
    fun loadedSignatures(): List<String> = views.keys.toList()

    fun close() {
      if (closed) return
      closed = true
      primary?.close()
      primary = null
      views.values.forEach { runCatching { it.first.close() } }
      views.clear()
      imageInput = null
      tempFile?.delete()
    }
  }

  private val byHandle = HashMap<String, Model>()
  private val byKey = HashMap<String, Model>()
  private var nextId = 1

  /** Serialises loads (no duplicate interpreters for one path) without blocking get()/unload(). */
  private val loadLock = Any()

  /** Loads (or returns the cached handle of) the model at [uri]. */
  fun load(context: Context, uri: String): String {
    return synchronized(loadLock) { loadLocked(context, uri) }
  }

  private fun loadLocked(context: Context, uri: String): String {
    val parsed = UriUtils.parse(uri)
    val key = UriUtils.localFile(parsed)?.absolutePath ?: uri
    synchronized(this) { byKey[key]?.handle }?.let { return it }

    // Mapping the file and building the interpreter can take a while: done outside the registry
    // lock so inference on already-loaded models (which calls get()) is not held up.
    val (file, isTemp) = withErrorCode(ErrorCodes.MODEL, "read model file $uri") {
      UriUtils.materialize(context, parsed, "models", ".tflite")
    }
    try {
      val buffer = withErrorCode(ErrorCodes.MODEL, "map model file") { mapFile(file) }
      val (subgraphs, signatures) = withErrorCode(ErrorCodes.MODEL, "read model header ${file.name}") {
        TfliteFlatbuffer.subgraphCount(buffer) to TfliteFlatbuffer.signatures(buffer)
      }
      val multiShape = subgraphs > 1
      if (multiShape && signatures.isEmpty()) {
        throw OndeviceAiException(ErrorCodes.MODEL, "Model ${file.name} has $subgraphs subgraphs but no signatures.")
      }
      // Single-subgraph models: one interpreter right away (as before). Multi-shape models: one
      // per signature, created lazily by Model.interpreterFor().
      val primary = if (multiShape) null else withErrorCode(ErrorCodes.MODEL, "load model ${file.name}") {
        createInterpreter(buffer)
      }
      return synchronized(this) {
        val handle = "model-${nextId++}"
        val model = Model(
          handle, key, file, if (isTemp) file else null,
          if (multiShape) signatures else emptyMap(),
          primary, if (multiShape) null else buffer, maxViewsPerModel, ::createInterpreter
        )
        byHandle[handle] = model
        byKey[key] = model
        handle
      }
    } catch (e: Throwable) {
      if (isTemp) file.delete()
      throw e
    }
  }

  @Synchronized
  fun get(handle: String): Model =
    byHandle[handle]
      ?: throw OndeviceAiException(ErrorCodes.MODEL, "Unknown model handle '$handle'. Call loadModel() first.")

  @Synchronized
  fun unload(handle: String): Boolean {
    val model = byHandle.remove(handle) ?: return false
    byKey.remove(model.key)
    synchronized(model.lock) { model.close() }
    return true
  }

  @Synchronized
  fun closeAll() {
    byHandle.values.forEach { model -> runCatching { synchronized(model.lock) { model.close() } } }
    byHandle.clear()
    byKey.clear()
  }

  /**
   * Runs [model] on one float32 input. When [inputShape] differs from the current input shape the
   * input is resized first (works for models with dynamic dimensions; fixed-shape models reject
   * it with E_MODEL). Returns the requested outputs (all of them when [outputIndices] is null).
   * [signature] picks the shape of a multi-shape model (null: its first signature).
   * Must be called while holding `model.lock`.
   */
  fun runLocked(
    model: Model,
    input: ByteBuffer,
    inputShape: IntArray?,
    outputIndices: IntArray? = null,
    signature: String? = null
  ): List<TensorOutput> {
    val interpreter = model.interpreterFor(signature)
    if (interpreter.inputTensorCount != 1) {
      throw OndeviceAiException(ErrorCodes.MODEL, "Only single-input models are supported (got ${interpreter.inputTensorCount}).")
    }
    if (inputShape != null && !interpreter.getInputTensor(0).shape().contentEquals(inputShape)) {
      withErrorCode(ErrorCodes.MODEL, "resize model input to ${inputShape.contentToString()}") {
        interpreter.resizeInput(0, inputShape)
        interpreter.allocateTensors()
      }
    }
    val inputTensor = interpreter.getInputTensor(0)
    if (inputTensor.dataType() != DataType.FLOAT32) {
      throw OndeviceAiException(ErrorCodes.MODEL, "Model input must be float32 (got ${inputTensor.dataType()}).")
    }
    if (input.capacity() != inputTensor.numBytes()) {
      throw OndeviceAiException(
        ErrorCodes.MODEL,
        "Input has ${input.capacity() / 4} values but the model expects ${inputTensor.numBytes() / 4} " +
          "(shape ${inputTensor.shape().contentToString()})."
      )
    }

    val indices = outputIndices ?: IntArray(interpreter.outputTensorCount) { it }
    val buffers = HashMap<Int, Any>()
    for (i in indices) {
      val tensor = interpreter.getOutputTensor(i)
      if (tensor.dataType() != DataType.FLOAT32) {
        throw OndeviceAiException(ErrorCodes.MODEL, "Model output $i must be float32 (got ${tensor.dataType()}).")
      }
      // Fresh direct buffer per call: it is handed to JS as an ArrayBuffer without copying.
      buffers[i] = ByteBuffer.allocateDirect(tensor.numBytes()).order(ByteOrder.nativeOrder())
    }

    input.rewind()
    withErrorCode(ErrorCodes.MODEL, "run the model") {
      interpreter.runForMultipleInputsOutputs(arrayOf<Any>(input), buffers)
    }
    return indices.map { i ->
      val data = buffers[i] as ByteBuffer
      data.rewind()
      TensorOutput(data, interpreter.getOutputTensor(i).shape())
    }
  }

  /** Input tensor 0 shape of the interpreter that [signature] selects. Caller holds `model.lock`. */
  fun inputShapeLocked(model: Model, signature: String?): IntArray =
    model.interpreterFor(signature).getInputTensor(0).shape()

  private fun mapFile(file: File): ByteBuffer =
    FileInputStream(file).use { stream ->
      stream.channel.map(FileChannel.MapMode.READ_ONLY, 0, stream.channel.size())
    }

  /** CPU interpreter with XNNPACK; retried without XNNPACK if the delegate rejects the graph. */
  private fun createInterpreter(model: ByteBuffer): Interpreter =
    try {
      Interpreter(model, Interpreter.Options().setNumThreads(numThreads).setUseXNNPACK(true))
    } catch (e: Exception) {
      Log.w(TAG, "XNNPACK interpreter failed (${e.message}); retrying without XNNPACK")
      Interpreter(model, Interpreter.Options().setNumThreads(numThreads).setUseXNNPACK(false))
    }

  internal companion object {
    const val TAG = "OndeviceAi"

    /**
     * A writable view of [file] whose changes never reach the file: a copy-on-write (PRIVATE)
     * mapping, so only the patched header page is copied. Falls back to reading the file into a
     * direct buffer if the file cannot be opened for writing.
     */
    fun mapPrivate(file: File): ByteBuffer =
      try {
        RandomAccessFile(file, "rw").use { raf ->
          raf.channel.map(FileChannel.MapMode.PRIVATE, 0, raf.length())
        }
      } catch (e: Exception) {
        FileInputStream(file).use { stream ->
          val size = stream.channel.size()
          require(size <= Int.MAX_VALUE) { "model file too large" }
          val buffer = ByteBuffer.allocateDirect(size.toInt())
          while (buffer.hasRemaining() && stream.channel.read(buffer) >= 0) Unit
          buffer.rewind()
          buffer
        }
      }
  }
}
