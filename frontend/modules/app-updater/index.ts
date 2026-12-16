// Local Expo module "app-updater" (Android only; autolinked from frontend/modules).
//
//   import * as AppUpdater from '../../modules/app-updater';
//   if (AppUpdater.isAvailable()) { const state = AppUpdater.getInstallState(); ... }
//
// Errors carry `.code` (see AppUpdaterErrorCode). On iOS / web every call except
// isAvailable() throws E_UNAVAILABLE.
export {
  getInstallState,
  inspectApk,
  installApk,
  isAvailable,
  openInstallPermissionSettings,
  sha256File,
} from './src/AppUpdaterModule';

export type {
  ApkInfo,
  AppUpdaterError,
  AppUpdaterErrorCode,
  InstallState,
} from './src/AppUpdater.types';
