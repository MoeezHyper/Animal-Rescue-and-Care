// Immediate local "Donation received" notification shown after a successful
// payment. Best-effort: on web, in builds without expo-notifications, or when
// permission is denied it silently does nothing — it never throws.

import { Platform } from "react-native";
import { initAppointmentReminders } from "./appointmentReminders";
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

async function hasPermission() {
  if (!Notifications) return false;
  return safe(async () => {
    let perm = await Notifications.getPermissionsAsync();
    if (perm.granted || perm.ios?.status === 3 /* provisional */) return true;
    if (perm.canAskAgain === false) return false;
    perm = await Notifications.requestPermissionsAsync();
    return Boolean(perm.granted);
  }, false);
}

/**
 * Show "Donation received — thank you!" right away.
 * @param {object} receipt  receipt object returned by POST /donations
 * @returns {Promise<boolean>} true when a notification was posted
 */
export async function notifyDonationReceived(receipt) {
  if (!Notifications || !receipt) return false;
  return safe(async () => {
    initAppointmentReminders(); // sets the foreground handler once (idempotent)
    if (!(await hasPermission())) return false;
    await ensureChannel();
    const cause = receipt.campaign_title || "General fund";
    await Notifications.scheduleNotificationAsync({
      content: {
        title: "❤️ Donation received — thank you!",
        body: `${formatRs(receipt.amount)} to ${cause}. Receipt ${receipt.receipt_number}`,
        data: { type: "donation", donationId: receipt.donation_id, receiptNumber: receipt.receipt_number },
      },
      // Immediate delivery; on Android route it through our channel.
      trigger: Platform.OS === "android" ? { channelId: CHANNEL_ID } : null,
    });
    return true;
  }, false);
}
