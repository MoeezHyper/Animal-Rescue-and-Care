// Re-sync local appointment + vaccine reminders for the signed-in pet owner.
// Throttled (at most once every 5 minutes per user, e.g. on every return to the
// foreground) and never overlapping a resync that is still running. Background
// requests: a 429 keeps the existing reminders (like offline) and is never shown.

import { refreshAppointmentReminders } from "./appointmentReminders";
import { refreshVaccineReminders } from "./vaccineReminders";
import { createThrottledRunner } from "./notificationLogic";

export const RESYNC_INTERVAL_MS = 5 * 60 * 1000;

/**
 * resyncReminders(userId)                 -> throttled (AppState 'active')
 * resyncReminders(userId, { force: true }) -> now (sign-in), still serialised
 * Resolves false when skipped. Never rejects.
 */
export const resyncReminders = createThrottledRunner(
  (userId) => Promise.all([
    refreshAppointmentReminders(userId, { background: true }),
    refreshVaccineReminders(userId, { background: true }),
  ]),
  { intervalMs: RESYNC_INTERVAL_MS }
);
