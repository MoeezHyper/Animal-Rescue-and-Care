package expo.modules.ondeviceai

import java.io.File
import java.util.concurrent.CompletableFuture
import java.util.concurrent.ExecutionException
import java.util.concurrent.locks.ReentrantLock

/**
 * One multi-threaded CPU job at a time, process-wide.
 *
 * Each interpreter runs XNNPACK with [OndeviceAiModule]'s INTERPRETER_THREADS threads, whose
 * pthreadpool workers spin while they wait for each other. Two such inferences at once on a phone
 * with that many cores is not 2x the work but far worse: measured on the host with the app's YOLO
 * models pinned to 4 cores, cat/dog + breed in parallel (4 + 4 threads) took 4.1-5.0 s instead of
 * 0.3-0.4 s back to back. So inferences (and the parallel resampler) take this lock, while the
 * single-threaded parts (image decode, letterbox, audio demux) of other calls keep overlapping.
 * Lock order: a model's own lock first, then this one (never the other way round).
 */
internal object ComputeGate {
  private val lock = ReentrantLock(true)

  inline fun <T> run(block: () -> T): T {
    acquire()
    try {
      return block()
    } finally {
      release()
    }
  }

  fun acquire() = lock.lock()

  fun release() = lock.unlock()
}

/**
 * A small LRU cache whose values are computed at most once per key even when several threads ask
 * at the same time (single flight): the first caller computes, the others wait for its result.
 * Failures are not cached (every waiter of that attempt gets the same exception; the next call
 * computes again). Values must be immutable once computed: they are shared between threads.
 */
internal class SingleFlightCache<K : Any, V : Any>(private val capacity: Int) {
  private val entries = object : LinkedHashMap<K, CompletableFuture<V>>(8, 0.75f, true) {
    override fun removeEldestEntry(eldest: MutableMap.MutableEntry<K, CompletableFuture<V>>): Boolean = size > capacity
  }

  private val computeCount = java.util.concurrent.atomic.AtomicInteger()

  /** Number of times a value was actually computed (tests, diagnostics). */
  val computations: Int get() = computeCount.get()

  fun get(key: K, compute: () -> V): V {
    var owner = false
    val future = synchronized(this) {
      entries[key] ?: CompletableFuture<V>().also {
        entries[key] = it
        owner = true
      }
    }
    if (owner) {
      try {
        computeCount.incrementAndGet()
        val value = compute()
        future.complete(value)
        return value
      } catch (t: Throwable) {
        synchronized(this) { if (entries[key] === future) entries.remove(key) }
        future.completeExceptionally(t)
        throw t
      }
    }
    try {
      return future.get()
    } catch (e: ExecutionException) {
      throw e.cause ?: e
    }
  }

  fun clear() = synchronized(this) { entries.clear() }

  fun size(): Int = synchronized(this) { entries.size }
}

/**
 * Identity of a local file's current content: path + size + modification time. Null when [file]
 * is not an existing regular file (content:// URIs have no stable identity, so nothing about them
 * is ever cached or reused).
 */
internal data class FileStamp(val path: String, val length: Long, val lastModified: Long) {
  override fun toString() = "$length:$lastModified"

  companion object {
    fun of(file: File?): FileStamp? {
      if (file == null || !file.isFile) return null
      val length = file.length()
      val modified = file.lastModified()
      if (modified <= 0L) return null
      return FileStamp(file.absolutePath, length, modified)
    }
  }
}

/** Cache key of a detector-prepared image (see [ImagePipeline.prepareForDetector]). */
internal data class PreparedImageKey(val file: FileStamp, val maxDim: Int, val jpegQuality: Int)

/**
 * Runs one fixed-shape model over [count] consecutive inputs packed back to back in [input]
 * (each [itemBytes] long) and packs each output index's results back to back, item by item.
 * Pure orchestration (the interpreter call is [runOne]) so the JVM tests can check the packing.
 * Each item is copied into its own buffer before [runOne], exactly as a single runModel() call
 * would receive it, so the outputs are those of [count] separate calls.
 */
internal object BatchPacking {
  class Packed(val data: List<java.nio.ByteBuffer>, val shapes: List<IntArray>)

  fun run(
    input: ByteArray,
    count: Int,
    itemBytes: Int,
    runOne: (java.nio.ByteBuffer) -> List<TensorOutput>
  ): Packed {
    require(count > 0 && itemBytes > 0 && input.size.toLong() == count.toLong() * itemBytes) {
      "batch of $count x $itemBytes bytes does not match ${input.size} input bytes"
    }
    val item = java.nio.ByteBuffer.allocateDirect(itemBytes).order(java.nio.ByteOrder.nativeOrder())
    var packed: MutableList<java.nio.ByteBuffer>? = null
    var shapes: List<IntArray>? = null
    for (i in 0 until count) {
      item.clear()
      item.put(input, i * itemBytes, itemBytes)
      item.rewind()
      val outputs = runOne(item)
      if (packed == null) {
        shapes = outputs.map { it.shape }
        packed = outputs.map { out ->
          java.nio.ByteBuffer.allocateDirect(out.data.capacity() * count).order(java.nio.ByteOrder.nativeOrder())
        }.toMutableList()
      }
      check(outputs.size == packed.size) { "model returned ${outputs.size} outputs for item $i, ${packed.size} before" }
      outputs.forEachIndexed { o, out ->
        check(out.shape.contentEquals(shapes!![o])) { "output $o changed shape at item $i" }
        val src = out.data.duplicate()
        src.rewind()
        packed[o].put(src)
      }
    }
    packed!!.forEach { it.rewind() }
    return Packed(packed, shapes!!)
  }
}
