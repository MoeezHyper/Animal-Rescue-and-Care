import { Platform } from 'react-native';
import { requireOptionalNativeModule } from 'expo-modules-core';

import type {
  ApkInfo,
  AppUpdaterError,
  InstallState,
  NativeAppUpdaterModule,
} from './AppUpdater.types';

// null on iOS / web, in Expo Go, and in dev clients built before this module existed.
const Native = Platform.OS === 'android'
  ? requireOptionalNativeModule<NativeAppUpdaterModule>('AppUpdater')
  : null;

const CAUSE_SEPARATOR = '→ Caused by: ';

function makeError(code: string, message: string, cause?: unknown): AppUpdaterError {
  const error = new Error(message) as AppUpdaterError;
  error.name = 'AppUpdaterError';
  error.code = code;
  if (cause !== undefined) error.cause = cause;
  return error;
}

/** Native rejections read "Call to function 'AppUpdater.x' has been rejected.\n→ Caused by: <msg>": keep code + <msg>. */
function normalizeError(error: unknown): AppUpdaterError {
  const raw = error as { code?: unknown; message?: unknown } | null | undefined;
  const code = typeof raw?.code === 'string' && raw.code ? raw.code : 'E_UNKNOWN';
  let message = typeof raw?.message === 'string' ? raw.message : String(error);
  const start = message.indexOf(CAUSE_SEPARATOR);
  if (start >= 0) {
    message = message.slice(start + CAUSE_SEPARATOR.length);
    const nested = message.indexOf(CAUSE_SEPARATOR);
    if (nested >= 0) message = message.slice(0, nested);
  }
  return makeError(code, message.trim() || 'App update failed.', error);
}

function requireNative(): NativeAppUpdaterModule {
  if (!Native) throw makeError('E_UNAVAILABLE', 'In-app updates are not available in this build of the app.');
  return Native;
}

function callSync<T>(fn: (native: NativeAppUpdaterModule) => T): T {
  const native = requireNative();
  try {
    return fn(native);
  } catch (error) {
    throw normalizeError(error);
  }
}

async function callAsync<T>(fn: (native: NativeAppUpdaterModule) => Promise<T>): Promise<T> {
  const native = requireNative();
  try {
    return await fn(native);
  } catch (error) {
    throw normalizeError(error);
  }
}

/** True on Android builds that include the native module. */
export function isAvailable(): boolean {
  return Native != null;
}

export function getInstallState(): InstallState {
  return callSync((n) => n.getInstallState());
}

/** Opens this app's "Install unknown apps" page (Android 8+). */
export function openInstallPermissionSettings(): void {
  callSync((n) => n.openInstallPermissionSettings());
}

/** Lowercase hex SHA-256 of a file in the app's cache directory (streamed natively). */
export function sha256File(fileUri: string): Promise<string> {
  return callAsync((n) => n.sha256File(fileUri));
}

/** Package name, version and signing certificates of a downloaded APK (cache directory only). */
export function inspectApk(fileUri: string): Promise<ApkInfo> {
  return callAsync((n) => n.inspectApk(fileUri));
}

/** Hands the APK (cache directory only) to the system package installer. The user confirms there. */
export function installApk(fileUri: string): void {
  callSync((n) => n.installApk(fileUri));
}
