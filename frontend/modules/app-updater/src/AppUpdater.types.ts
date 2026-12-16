export type InstallState = {
  sdkInt: number;
  packageName: string;
  versionCode: number;
  versionName: string | null;
  /** Android 8+: the "Install unknown apps" switch for this app. Always true below 8. */
  canRequestPackageInstalls: boolean;
  /** Lowercase hex SHA-256 of each signing certificate (more than one after key rotation). */
  signingCertSha256: string[];
  installerPackageName: string | null;
};

export type ApkInfo = {
  packageName: string;
  versionCode: number;
  versionName: string | null;
  /** null when the archive's signing info could not be read (the installer still checks it). */
  signingCertSha256: string[] | null;
};

export type AppUpdaterErrorCode =
  | 'E_UNAVAILABLE'
  | 'E_BAD_URI'
  | 'E_NO_FILE'
  | 'E_APK_INVALID'
  | 'E_UNKNOWN'
  | (string & {});

export type AppUpdaterError = Error & { code: AppUpdaterErrorCode; cause?: unknown };

export type NativeAppUpdaterModule = {
  getInstallState(): InstallState;
  openInstallPermissionSettings(): void;
  sha256File(fileUri: string): Promise<string>;
  inspectApk(fileUri: string): Promise<ApkInfo>;
  installApk(fileUri: string): void;
};
