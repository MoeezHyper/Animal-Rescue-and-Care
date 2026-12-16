// Immediate local "Donation received" notification shown after a successful
// payment. Best-effort: on web, in builds without expo-notifications, or when
// permission is denied it silently does nothing — it never throws.

import { Platform } from "react-native";
import { ensureNotificationPermission, initAppointmentReminders } from "./appointmentReminders";
import { formatRs } from "./donationFormat";

let Notifications = null;
try {
  // eslint-disable-next-line global-require
  Notifications = Platform.OS === "web" ? null : require("expo-notifications");
} catch (e) {
  Notifications = null;
}

const CHANNEL_ID = "donations";
let channelReady = null;

const safe = async (fn, fallback = null) => {
  try {
    return await fn();
  } catch (e) {
    return fallback;
  }
};

function ensureChannel() {
  if (!Notifications || Platform.OS !== "android") return Promise.resolve();
  if (!channelReady) {
    channelReady = safe(() =>
      Notifications.setNotificationChannelAsync(CHANNEL_ID, {
        name: "Donation confirmations",
        importance: Notifications.AndroidImportance?.HIGH ?? 4,
        vibrationPattern: [0, 200, 150, 200],
        lightColor: "#16a34a",
      })
    );
  }
  return channelReady;
}

/**
 * Show "Donation received — thank you!" right away.
 * @param {object} receipt  receipt object returned by POST /donations
 * @param {{ userId?: string }} [opts]  signed-in donor (tap opens their receipt only)
 * @returns {Promise<boolean>} true only when a notification was actually posted:
 *   false on web / without expo-notifications, when permission is denied, when
 *   the user switched the "Donation confirmations" channel off, or on any
 *   native error. Never throws.
 */
export async function notifyDonationReceived(receipt, opts) {
  if (!Notifications || !receipt) return false;
  return safe(async () => {
    initAppointmentReminders(); // sets the foreground handler once (idempotent)
    // Shared with the reminder modules so concurrent callers get one prompt.
    if (!(await ensureNotificationPermission())) return false;
    await ensureChannel();
    if (Platform.OS === "android") {
      // A channel the user blocked in Settings swallows the notification silently.
      const channel = await safe(() => Notifications.getNotificationChannelAsync(CHANNEL_ID));
      if (channel && channel.importance === (Notifications.AndroidImportance?.NONE ?? 2)) return false;
    }
    const cause = receipt.campaign_title || "General fund";
    const data = { type: "donation", donationId: receipt.donation_id, receiptNumber: receipt.receipt_number };
    if (opts?.userId) data.uid = opts.userId;
    const request = {
      content: {
        title: "❤️ Donation received — thank you!",
        body: `${formatRs(receipt.amount)} to ${cause}. Receipt ${receipt.receipt_number}`,
        data,
      },
      // Immediate delivery; on Android route it through our channel.
      trigger: Platform.OS === "android" ? { channelId: CHANNEL_ID } : null,
    };
    // A returned id only means "handed to the OS". expo drops a foreground
    // notification if the JS handler doesn't answer within 3 s (busy JS thread
    // right after payment), so confirm it is really in the shade; retry once.
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const id = await Notifications.scheduleNotificationAsync(request);
      if (!id) return false;
      const shown = await waitUntilPresented(id);
      if (shown !== false) return true; // true, or can't tell (API missing) → trust the id
    }
    return false;
  }, false);
}

const PRESENT_POLL_MS = 250;
const PRESENT_TIMEOUT_MS = 3600; // just past expo's 3 s foreground-handler timeout

/** true once `id` is in the shade, false if it never shows, null if we can't check. */
async function waitUntilPresented(id) {
  if (typeof Notifications.getPresentedNotificationsAsync !== "function") return null;
  const deadline = Date.now() + PRESENT_TIMEOUT_MS;
  for (;;) {
    const list = await safe(() => Notifications.getPresentedNotificationsAsync(), null);
    if (list === null) return null;
    if (list.some((n) => n?.request?.identifier === id)) return true;
    if (Date.now() >= deadline) return false;
    await new Promise((r) => setTimeout(r, PRESENT_POLL_MS));
  }
}
