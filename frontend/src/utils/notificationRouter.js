// Tap-to-open for local notifications: one app-wide router (see
// createNotificationRouter in notificationLogic.js). AppNavigator starts it and
// keeps its context (signed-in user, role, navigation ref) up to date.

import { Platform } from "react-native";
import { createNotificationRouter } from "./notificationLogic";

let Notifications = null;
try {
  // eslint-disable-next-line global-require
  Notifications = Platform.OS === "web" ? null : require("expo-notifications");
} catch (e) {
  Notifications = null;
}

export const notificationRouter = createNotificationRouter({ notifications: Notifications });
