package expo.modules.appupdater

import android.content.Intent
import android.content.pm.PackageInfo
import android.content.pm.PackageManager
import android.content.pm.Signature
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.content.FileProvider
import androidx.core.content.pm.PackageInfoCompat
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.File
import java.security.MessageDigest

private class UpdaterException(code: String, message: String, cause: Throwable? = null) :
  CodedException(code, message, cause)

/**
 * Self-update helpers for a sideloaded release APK (src/services/appUpdate.js):
 * installed version + signing certificate, the "Install unknown apps" settings page,
 * streaming SHA-256 of the downloaded file, a pre-install check of the APK, and handing
 * the APK to the system package installer. The user confirms every install there.
 */
class AppUpdaterModule : Module() {
  private val ctx get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()

  override fun definition() = ModuleDefinition {
    Name("AppUpdater")

    // Cheap PackageManager reads.
    Function("getInstallState") {
      val pm = ctx.packageManager
      val self = packageInfo(pm, ctx.packageName)
      val canInstall = if (Build.VERSION.SDK_INT >= 26) pm.canRequestPackageInstalls() else true
      mapOf(
        "sdkInt" to Build.VERSION.SDK_INT,
        "packageName" to ctx.packageName,
        "versionCode" to PackageInfoCompat.getLongVersionCode(self).toDouble(),
        "versionName" to self.versionName,
        "canRequestPackageInstalls" to canInstall,
        "signingCertSha256" to certs(self),
        "installerPackageName" to installerOf(pm)
      )
    }

    // Opens this app's "Install unknown apps" switch (API 26+). JS re-checks when the app is active again.
    Function("openInstallPermissionSettings") {
      val intent = if (Build.VERSION.SDK_INT >= 26) {
        Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${ctx.packageName}"))
      } else {
        Intent(Settings.ACTION_SECURITY_SETTINGS)
      }
      appContext.throwingActivity.startActivity(intent)
    }

    AsyncFunction("sha256File") Coroutine { fileUri: String ->
      withContext(Dispatchers.IO) {
        val file = toFile(fileUri)
        val md = MessageDigest.getInstance("SHA-256")
        file.inputStream().use { s ->
          val buf = ByteArray(1 shl 20)
          while (true) {
            val n = s.read(buf)
            if (n < 0) break
            md.update(buf, 0, n)
          }
        }
        hex(md.digest())
      }
    }

    AsyncFunction("inspectApk") Coroutine { fileUri: String ->
      withContext(Dispatchers.IO) {
        val file = toFile(fileUri)
        val info = archiveInfo(ctx.packageManager, file.absolutePath)
          ?: throw UpdaterException("E_APK_INVALID", "The downloaded file is not a valid app package.")
        val apkCerts = certs(info)
        mapOf(
          "packageName" to info.packageName,
          "versionCode" to PackageInfoCompat.getLongVersionCode(info).toDouble(),
          "versionName" to info.versionName,
          // null = unknown (no signing info from the archive); JS skips the pre-check then.
          "signingCertSha256" to (if (apkCerts.isEmpty()) null else apkCerts)
        )
      }
    }

    Function("installApk") { fileUri: String ->
      val file = toFile(fileUri)
      val uri = FileProvider.getUriForFile(ctx, "${ctx.packageName}.FileSystemFileProvider", file)
      val intent = Intent(Intent.ACTION_VIEW).apply {
        setDataAndType(uri, "application/vnd.android.package-archive")
        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
      }
      // If the user confirms, the system replaces the app and this process is killed.
      appContext.throwingActivity.startActivity(intent)
    }
  }

  private fun toFile(fileUri: String): File {
    val path = Uri.parse(fileUri).path ?: throw UpdaterException("E_BAD_URI", "Bad file URI")
    val f = File(path)
    if (!f.isFile) throw UpdaterException("E_NO_FILE", "Update file not found")
    // Must be inside cacheDir (the FileProvider's cache-path): refuse anything else.
    if (!f.canonicalPath.startsWith(ctx.cacheDir.canonicalPath + File.separator)) {
      throw UpdaterException("E_BAD_URI", "Update file must be in the cache directory")
    }
    return f
  }

  private fun hex(bytes: ByteArray): String = bytes.joinToString("") { "%02x".format(it) }

  @Suppress("DEPRECATION")
  private fun signingFlags(): Int =
    if (Build.VERSION.SDK_INT >= 28) PackageManager.GET_SIGNING_CERTIFICATES else PackageManager.GET_SIGNATURES

  @Suppress("DEPRECATION")
  private fun packageInfo(pm: PackageManager, pkg: String): PackageInfo = pm.getPackageInfo(pkg, signingFlags())

  @Suppress("DEPRECATION")
  private fun archiveInfo(pm: PackageManager, path: String): PackageInfo? = pm.getPackageArchiveInfo(path, signingFlags())

  @Suppress("DEPRECATION")
  private fun certs(info: PackageInfo): List<String> {
    val sigs: Array<Signature>? = if (Build.VERSION.SDK_INT >= 28) {
      val si = info.signingInfo ?: return emptyList()
      if (si.hasMultipleSigners()) si.apkContentsSigners else si.signingCertificateHistory
    } else {
      info.signatures
    }
    return sigs.orEmpty().map { s -> hex(MessageDigest.getInstance("SHA-256").digest(s.toByteArray())) }
  }

  @Suppress("DEPRECATION")
  private fun installerOf(pm: PackageManager): String? = try {
    if (Build.VERSION.SDK_INT >= 30) {
      pm.getInstallSourceInfo(ctx.packageName).installingPackageName
    } else {
      pm.getInstallerPackageName(ctx.packageName)
    }
  } catch (e: Exception) {
    null
  }
}
