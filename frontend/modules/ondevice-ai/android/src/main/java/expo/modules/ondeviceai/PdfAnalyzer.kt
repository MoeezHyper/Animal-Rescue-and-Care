package expo.modules.ondeviceai

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.Matrix
import android.graphics.pdf.PdfRenderer
import android.net.Uri
import android.os.ParcelFileDescriptor
import com.tom_roush.pdfbox.android.PDFBoxResourceLoader
import com.tom_roush.pdfbox.pdmodel.PDDocument
import com.tom_roush.pdfbox.pdmodel.PDPage
import com.tom_roush.pdfbox.pdmodel.PDPageContentStream
import com.tom_roush.pdfbox.pdmodel.encryption.InvalidPasswordException
import com.tom_roush.pdfbox.pdmodel.font.PDType1Font
import com.tom_roush.pdfbox.text.PDFTextStripper
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileOutputStream
import java.util.UUID
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * Splits a PDF into per-page OCR jobs with the same rules as the server's
 * `_extract_pdf_pages_locked` (ai-services/app.py):
 *
 * - user-password protected -> E_PDF_PASSWORD; zero pages -> E_PDF_EMPTY; unparsable -> E_PDF_CORRUPT;
 * - at most `maxPages` pages (truncated = pageCount > maxPages);
 * - a page whose text layer (PDFBox PDFTextStripper with sortByPosition, the PyMuPDF
 *   `get_text(sort=True)` equivalent) holds >= `minAlnum` letters/digits is returned as lines;
 * - other pages are rendered with the platform PdfRenderer at min(dpi/72, maxDim/max(w, h)) zoom
 *   onto white (PdfRenderer leaves unpainted pixels transparent) and saved as PNG for OCR.
 */
internal class PdfAnalyzer {
  class Options(val maxPages: Int, val dpi: Double, val maxDim: Double, val minAlnum: Int)

  @Volatile
  private var pdfBoxReady = false

  fun analyze(context: Context, uri: Uri, options: Options): Map<String, Any?> {
    ensurePdfBox(context)
    val pageDir = UriUtils.cacheDir(context, "pdf")
    UriUtils.pruneOldFiles(pageDir, STALE_FILE_AGE_MS)

    val (file, isTemp) = try {
      UriUtils.materialize(context, uri, "pdf", ".pdf")
    } catch (e: Throwable) {
      throw OndeviceAiException(ErrorCodes.PDF_CORRUPT, CORRUPT_MESSAGE, e)
    }
    try {
      val maxPages = max(1, options.maxPages)
      val (pageCount, texts) = readTextLayer(file, maxPages)
      val pages = ArrayList<Map<String, Any?>>(texts.size)
      var renderer: PdfRenderer? = null
      var descriptor: ParcelFileDescriptor? = null
      try {
        texts.forEachIndexed { index, text ->
          if (PdfTextRules.alnumCount(text) >= options.minAlnum) {
            pages += mapOf("index" to index, "source" to "text", "lines" to PdfTextRules.splitLines(text))
            return@forEachIndexed
          }
          if (renderer == null) {
            try {
              descriptor = ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY)
              renderer = PdfRenderer(descriptor!!)
            } catch (e: Throwable) {
              // E.g. SecurityException for owner-password encrypted files, which PDFBox (and the
              // server) open fine with the empty user password: let the server render them.
              throw OndeviceAiException(ErrorCodes.PDF_RENDER, "This PDF page cannot be rendered on this device.", e)
            }
          }
          pages += renderPage(renderer!!, index, options, pageDir)
        }
      } finally {
        runCatching { renderer?.close() }
        runCatching { descriptor?.close() }
      }
      return mapOf("pageCount" to pageCount, "truncated" to (pageCount > maxPages), "pages" to pages)
    } finally {
      if (isTemp) file.delete()
    }
  }

  /**
   * Initialises PDFBox and runs its parser, text stripper (incl. the standard-font metrics) and the
   * platform renderer once on a tiny generated PDF, so the first real PDF does not pay for class
   * loading and resource parsing. Nothing is kept except the warmed-up libraries.
   */
  fun warmUp(context: Context) {
    ensurePdfBox(context)
    val bytes = ByteArrayOutputStream().use { out ->
      PDDocument().use { document ->
        val page = PDPage()
        document.addPage(page)
        PDPageContentStream(document, page).use { stream ->
          stream.beginText()
          stream.setFont(PDType1Font.HELVETICA, 12f)
          stream.newLineAtOffset(72f, 720f)
          stream.showText("Warm up 0123")
          stream.endText()
        }
        document.save(out)
      }
      out.toByteArray()
    }
    PDDocument.load(bytes, "").use { document ->
      PDFTextStripper().apply { sortByPosition = true }.getText(document)
    }
    val file = File.createTempFile("warm-", ".pdf", UriUtils.cacheDir(context, "pdf"))
    try {
      file.writeBytes(bytes)
      ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY).use { descriptor ->
        val renderer = PdfRenderer(descriptor)
        try {
          renderer.openPage(0).use { page ->
            val bitmap = Bitmap.createBitmap(32, 32, Bitmap.Config.ARGB_8888)
            try {
              bitmap.eraseColor(Color.WHITE)
              page.render(bitmap, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)
            } finally {
              bitmap.recycle()
            }
          }
        } finally {
          renderer.close()
        }
      }
    } finally {
      file.delete()
    }
  }

  private fun ensurePdfBox(context: Context) {
    if (!pdfBoxReady) {
      synchronized(this) {
        if (!pdfBoxReady) {
          PDFBoxResourceLoader.init(context.applicationContext)
          pdfBoxReady = true
        }
      }
    }
  }

  /** Page count and the text layer of the first [maxPages] pages. */
  private fun readTextLayer(file: File, maxPages: Int): Pair<Int, List<String>> {
    try {
      // "" = try the empty user password, like PyMuPDF's needs_pass / PDFKit's isLocked.
      PDDocument.load(file, "").use { document ->
        val pageCount = document.numberOfPages
        if (pageCount == 0) {
          throw OndeviceAiException(ErrorCodes.PDF_EMPTY, "The PDF has no pages.")
        }
        val texts = (1..min(pageCount, maxPages)).map { page ->
          PDFTextStripper().apply {
            sortByPosition = true
            startPage = page
            endPage = page
          }.getText(document) ?: ""
        }
        return pageCount to texts
      }
    } catch (e: OndeviceAiException) {
      throw e
    } catch (e: InvalidPasswordException) {
      throw OndeviceAiException(ErrorCodes.PDF_PASSWORD, "This PDF is password protected. Please upload an unlocked copy.", e)
    } catch (e: Throwable) {
      // IOException for broken files; NoClassDefFoundError for certificate-encrypted files (no
      // BouncyCastle); OutOfMemoryError for pathological files.
      throw OndeviceAiException(ErrorCodes.PDF_CORRUPT, CORRUPT_MESSAGE, e)
    }
  }

  private fun renderPage(renderer: PdfRenderer, index: Int, options: Options, dir: File): Map<String, Any?> {
    try {
      renderer.openPage(index).use { page ->
        // Page size in points with /Rotate applied, like PyMuPDF's page.rect.
        val zoom = min(options.dpi / 72.0, options.maxDim / max(max(page.width, page.height), 1))
        val width = max(1, (page.width * zoom).roundToInt())
        val height = max(1, (page.height * zoom).roundToInt())
        val bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
        try {
          bitmap.eraseColor(Color.WHITE)
          val transform = Matrix().apply { setScale(zoom.toFloat(), zoom.toFloat()) }
          page.render(bitmap, null, transform, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)
          val out = File(dir, "${UUID.randomUUID()}-p${index + 1}.png")
          FileOutputStream(out).use { stream ->
            if (!bitmap.compress(Bitmap.CompressFormat.PNG, 100, stream)) {
              throw IllegalStateException("PNG encoding failed")
            }
          }
          return mapOf(
            "index" to index,
            "source" to "image",
            "imageUri" to Uri.fromFile(out).toString(),
            "width" to width,
            "height" to height
          )
        } finally {
          bitmap.recycle()
        }
      }
    } catch (e: OutOfMemoryError) {
      throw OndeviceAiException(ErrorCodes.PDF_RENDER, "Not enough memory to render PDF page ${index + 1}.", e)
    } catch (e: Throwable) {
      throw OndeviceAiException(ErrorCodes.PDF_RENDER, "Could not render PDF page ${index + 1}: ${e.message}", e)
    }
  }

  private companion object {
    const val CORRUPT_MESSAGE = "Invalid or corrupted PDF file."
    const val STALE_FILE_AGE_MS = 60 * 60 * 1000L
  }
}

/** Python string rules used by the server's PDF code (internal for tests). */
internal object PdfTextRules {
  /**
   * Python `sum(ch.isalnum() for ch in text)`: letters, decimal digits and other numeric
   * characters (letter numbers like roman numerals, superscripts, fractions).
   */
  fun alnumCount(text: String): Int {
    var count = 0
    var i = 0
    while (i < text.length) {
      val cp = text.codePointAt(i)
      if (Character.isLetterOrDigit(cp)) {
        count++
      } else {
        val type = Character.getType(cp)
        if (type == Character.LETTER_NUMBER.toInt() || type == Character.OTHER_NUMBER.toInt()) count++
      }
      i += Character.charCount(cp)
    }
    return count
  }

  /** Python `[ln.strip() for ln in text.splitlines() if ln.strip()]`. */
  fun splitLines(text: String): List<String> =
    text.split(LINE_BREAKS).map { it.trim() }.filter { it.isNotEmpty() }

  /** Every separator str.splitlines() honours (\r\n first so it counts as one break). */
  private val LINE_BREAKS = Regex("\r\n|[\n\r\u000B\u000C\u001C\u001D\u001E\u0085\u2028\u2029]")
}
