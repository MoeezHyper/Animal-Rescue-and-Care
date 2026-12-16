package expo.modules.ondeviceai

import android.content.Context
import android.net.Uri
import java.io.File
import java.io.FileInputStream
import java.io.FileNotFoundException
import java.io.InputStream

/**
 * Helpers for the URIs the app hands us: `file://` (expo-asset, document picker with
 * copyToCacheDirectory, image picker, recorder), `content://` (pickers on some devices),
 * `android.resource://` (embedded assets) and bare absolute paths.
 */
internal object UriUtils {
  /** Root of everything this module writes into the app cache directory. */
  private const val CACHE_ROOT = "ondevice-ai"

  fun parse(uri: String): Uri {
    val value = uri.trim()
    if (value.isEmpty()) {
      throw FileNotFoundException("Empty URI")
    }
    return if (value.startsWith("/")) Uri.fromFile(File(value)) else Uri.parse(value)
  }

  /** The local file behind a `file://` URI or bare path (percent-decoded), else null. */
  fun localFile(uri: Uri): File? =
    when (uri.scheme?.lowercase()) {
      null, "", "file" -> uri.path?.let(::File)
      else -> null
    }

  fun openInputStream(context: Context, uri: Uri): InputStream {
    localFile(uri)?.let { return FileInputStream(it) }
    return context.contentResolver.openInputStream(uri)
      ?: throw FileNotFoundException("Cannot open $uri")
  }

  /** A per-feature scratch directory inside the app cache, e.g. `cache/ondevice-ai/pdf`. */
  fun cacheDir(context: Context, name: String): File =
    File(context.cacheDir, "$CACHE_ROOT/$name").apply { mkdirs() }

  /**
   * Returns a seekable local file for [uri]. `file://` URIs are used in place; anything else is
   * copied into the cache. The boolean is true when the returned file is a temporary copy that
   * the caller must delete.
   */
  fun materialize(context: Context, uri: Uri, dirName: String, suffix: String): Pair<File, Boolean> {
    localFile(uri)?.let { file ->
      if (!file.isFile) {
        throw FileNotFoundException("File not found: ${file.path}")
      }
      return file to false
    }
    val out = File.createTempFile("in-", suffix, cacheDir(context, dirName))
    try {
      openInputStream(context, uri).use { input ->
        out.outputStream().use { output -> input.copyTo(output) }
      }
    } catch (e: Throwable) {
      out.delete()
      throw e
    }
    return out to true
  }

  /** Deletes files in [dir] older than [maxAgeMs] (best effort; keeps the cache from growing). */
  fun pruneOldFiles(dir: File, maxAgeMs: Long) {
    val cutoff = System.currentTimeMillis() - maxAgeMs
    dir.listFiles()?.forEach { file ->
      if (file.isFile && file.lastModified() < cutoff) {
        file.delete()
      }
    }
  }
}
