package expo.modules.ondeviceai

import expo.modules.kotlin.exception.CodedException
import kotlinx.coroutines.CancellationException

/**
 * Error codes surfaced to JS as `error.code`. The JS layer decides from the code whether an error
 * is shown to the user (password-protected PDF, empty PDF) or means this phone can't read the file.
 */
internal object ErrorCodes {
  /** Model file missing/unreadable, unknown handle, unsupported tensor type or shape, inference failure. */
  const val MODEL = "E_MODEL"

  /** Image could not be read or decoded (corrupt, unsupported format, absurdly large). */
  const val IMAGE_DECODE = "E_IMAGE_DECODE"

  /** Audio could not be read, demuxed or decoded. */
  const val AUDIO_DECODE = "E_AUDIO_DECODE"

  /** Text recognition failed (ML Kit / Vision error, unreadable image). */
  const val OCR = "E_OCR"

  /** PDF needs a user password (same rule as PyMuPDF `needs_pass`). */
  const val PDF_PASSWORD = "E_PDF_PASSWORD"

  /** PDF opened but has no pages. */
  const val PDF_EMPTY = "E_PDF_EMPTY"

  /** PDF could not be parsed at all. */
  const val PDF_CORRUPT = "E_PDF_CORRUPT"

  /**
   * PDF parsed, but an image-only page could not be rendered on this device (e.g. the platform
   * renderer rejects an owner-password-encrypted file). The file
   * itself may be fine, so the report is saved without details rather than refused.
   */
  const val PDF_RENDER = "E_PDF_RENDER"
}

/** A [CodedException] whose code is one of [ErrorCodes] and whose message is safe to log. */
internal class OndeviceAiException(
  code: String,
  message: String,
  cause: Throwable? = null
) : CodedException(code, message, cause)

/**
 * Runs [block] and converts any unexpected throwable (including OutOfMemoryError) into an
 * [OndeviceAiException] with [code], so JS always receives one of the documented codes.
 */
internal inline fun <T> withErrorCode(code: String, action: String, block: () -> T): T {
  try {
    return block()
  } catch (e: CodedException) {
    throw e
  } catch (e: CancellationException) {
    throw e
  } catch (e: OutOfMemoryError) {
    throw OndeviceAiException(code, "Not enough memory to $action.", e)
  } catch (e: Throwable) {
    throw OndeviceAiException(code, "Failed to $action: ${e.message ?: e.javaClass.simpleName}", e)
  }
}
