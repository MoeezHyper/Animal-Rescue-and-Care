// Pure helpers for local notifications (no React Native imports, so they can be
// unit-tested on the host):
//   - navigation targets carried in content.data and the routes they open,
//   - tap handling (warm + cold start) with de-duplication,
//   - "are reminders blocked?" from a permission response,
//   - a throttled, never-concurrent runner for the foreground resync.
//
// Runtime wiring lives in notificationRouter.js (taps), reminderResync.js
// (foreground resync) and hooks/useNotificationsBlocked.js (Settings hint).

// ── Targets ──────────────────────────────────────────────────────────────
// content.data shapes written by the reminder modules:
//   appointment: { type: "appointment", appointmentId, uid? }
//   vaccine:     { type: "vaccination", petId, vaccineKey, uid? }
//   donation:    { type: "donation", donationId, receiptNumber, uid? }

const APPT_ID = /^appt_(.+)_(24h|1h)$/;
// Vaccine item ids are "<petId>:<vaccineKey>" (GET /vaccinations/upcoming).
const VACC_ID = /^vacc_([^:]+):(.+)_(7d|due|overdue)$/;

/** data a reminder identifier implies (for stored content written without data). */
export function dataFromIdentifier(identifier) {
  const id = typeof identifier === "string" ? identifier : "";
  let m = APPT_ID.exec(id);
  if (m) return { type: "appointment", appointmentId: m[1] };
  m = VACC_ID.exec(id);
  if (m) return { type: "vaccination", petId: m[1], vaccineKey: m[2] };
  if (id.startsWith("vacc_")) return { type: "vaccination" };
  if (id.startsWith("appt_")) return { type: "appointment" };
  return null;
}

/**
 * Content to hand to scheduleNotificationAsync for a stored reminder: keeps
 * everything it had and makes sure data carries a navigation target (older
 * stored content may have none) plus the account it belongs to.
 */
export function withNavTarget(content, identifier, userId) {
  const base = content && typeof content === "object" ? content : {};
  const own = base.data && typeof base.data === "object" ? base.data : {};
  const data = { ...(dataFromIdentifier(identifier) || {}), ...own };
  if (userId) data.uid = userId;
  return { ...base, data };
}

const str = (v) => (v === undefined || v === null || v === "" ? null : String(v));

/** Normalised target { type, id?, userId? } from content.data (+ identifier fallback). */
export function targetFromData(data, identifier) {
  const d = { ...(dataFromIdentifier(identifier) || {}), ...(data && typeof data === "object" ? data : {}) };
  const userId = str(d.uid);
  switch (d.type) {
    case "appointment":
      return { type: "appointment", appointmentId: str(d.appointmentId), userId };
    case "vaccination":
    case "vaccine":
      // vaccineKey only from explicit data (ids like "p1:other:Lepto" are ambiguous).
      return {
        type: "vaccination",
        petId: str(d.petId),
        ...(str(data?.vaccineKey) ? { vaccineKey: str(data.vaccineKey) } : {}),
        userId,
      };
    case "donation":
      return { type: "donation", donationId: str(d.donationId), userId };
    default:
      return null;
  }
}

export const DEFAULT_ACTION_IDENTIFIER = "expo.modules.notifications.actions.DEFAULT";

/** Target for a NotificationResponse, or null (not ours / not a plain tap). */
export function targetFromResponse(response) {
  const request = response?.notification?.request;
  if (!request) return null;
  const action = response.actionIdentifier;
  // Only a tap on the notification itself (no custom actions are registered).
  if (action && action !== DEFAULT_ACTION_IDENTIFIER) return null;
  return targetFromData(request.content?.data, request.identifier);
}

/** Stable key for one delivered notification's tap (identifier + delivery time). */
export function responseKey(response) {
  const n = response?.notification;
  const id = n?.request?.identifier;
  if (!id) return null;
  return `${id}|${n.date ?? ""}|${response.actionIdentifier ?? ""}`;
}

// ── Routes ───────────────────────────────────────────────────────────────
// Every target opens a screen of MainNavigator's HomeStack (registered for all
// roles) or the Donate tab's stack (user / admin / ngo only). `initial: false`
// keeps the stack's root screen underneath, so Back works as usual.

const KNOWN_ROLES = ["user", "vet", "ngo", "admin"];
const DONATE_TAB_ROLES = ["user", "admin", "ngo"];

const nested = (tab, screen, params) => ({
  name: "Main",
  params: { screen: tab, params: { screen, params, initial: false } },
});

/** { name, params } for navigationRef.navigate, or null when this role has no such screen. */
export function routeForTarget(target, role) {
  if (!target || !KNOWN_ROLES.includes(role)) return null;
  switch (target.type) {
    case "appointment":
      return target.appointmentId
        ? nested("HomeTab", "AppointmentDetail", { appointmentId: target.appointmentId })
        : nested("HomeTab", "Appointments", undefined);
    case "vaccination":
      return nested("HomeTab", "Vaccination", target.petId
        ? { petId: target.petId, ...(target.vaccineKey ? { vaccineKey: target.vaccineKey } : {}) }
        : undefined);
    case "donation": {
      const tab = DONATE_TAB_ROLES.includes(role) ? "DonateTab" : "HomeTab";
      return target.donationId
        ? nested(tab, "DonationReceipt", { donationId: target.donationId })
        : nested(tab, "MyDonations", undefined);
    }
    default:
      return null;
  }
}

/**
 * True when `current` (navigationRef.getCurrentRoute()) already shows what
 * `route` (from routeForTarget) would open, e.g. the receipt the user is
 * looking at right after paying. Navigating there again would replace that
 * screen's params (React Navigation 7 navigate on the focused route) and drop
 * the ones it was opened with (receipt, justPaid, ...).
 */
export function isShowingRoute(current, route) {
  const leaf = route?.params?.params;
  if (!current || !leaf?.screen || current.name !== leaf.screen) return false;
  const want = leaf.params && typeof leaf.params === "object" ? leaf.params : {};
  const keys = Object.keys(want);
  return keys.length > 0 && keys.every((k) => want[k] != null && String(current.params?.[k]) === String(want[k]));
}

// ── Tap router ───────────────────────────────────────────────────────────

const MAX_HANDLED = 50;

/**
 * Routes notification taps to screens.
 *   notifications: the expo-notifications module (or a fake), may be null
 *   now:           clock (tests)
 *   pendingTtlMs:  a tap that can't be shown yet (signed out, navigator not
 *                  ready) is kept this long, then dropped
 * Context (setContext): { userId (signed in and in the main app, else null),
 *   role, isReady(): navigator can show Main, navigate(name, params),
 *   getCurrentRoute?(): focused leaf route, to skip re-opening it }.
 */
export function createNotificationRouter({ notifications = null, now = () => Date.now(), pendingTtlMs = 10 * 60 * 1000 } = {}) {
  const handled = new Set();
  let pending = null; // { target, at }
  let ctx = { userId: null, role: null, isReady: () => false, navigate: null };
  let sub = null;

  const clearNative = () => {
    try {
      if (notifications?.clearLastNotificationResponse) notifications.clearLastNotificationResponse();
      else if (notifications?.clearLastNotificationResponseAsync) notifications.clearLastNotificationResponseAsync().catch(() => {});
    } catch (e) {
      // best-effort
    }
  };

  function flush() {
    if (!pending) return false;
    if (now() - pending.at > pendingTtlMs) {
      pending = null;
      return false;
    }
    let ready = false;
    try {
      ready = Boolean(ctx.userId && ctx.navigate && ctx.isReady());
    } catch (e) {
      ready = false;
    }
    if (!ready) return false; // keep it until sign-in / navigator ready
    const { target } = pending;
    pending = null;
    // Belongs to another account (shared device): drop it.
    if (target.userId && target.userId !== ctx.userId) return false;
    const route = routeForTarget(target, ctx.role);
    if (!route) return false;
    try {
      // Already on that exact screen (e.g. tapped the donation banner on its receipt).
      if (ctx.getCurrentRoute && isShowingRoute(ctx.getCurrentRoute(), route)) return true;
    } catch (e) {
      // unknown current route: navigate as usual
    }
    try {
      ctx.navigate(route.name, route.params);
      return true;
    } catch (e) {
      return false;
    }
  }

  /** Handle one NotificationResponse. Returns true when it was new and ours. */
  function accept(response) {
    const key = responseKey(response);
    if (!key || handled.has(key)) return false;
    handled.add(key);
    if (handled.size > MAX_HANDLED) handled.delete(handled.values().next().value);
    // Consumed: a remount / JS reload must not route the same tap again.
    clearNative();
    const target = targetFromResponse(response);
    if (!target) return false;
    pending = { target, at: now() };
    flush();
    return true;
  }

  /** Subscribe to taps and pick up the one that cold-started the app. Idempotent. */
  function start() {
    if (sub || !notifications) return;
    try {
      sub = notifications.addNotificationResponseReceivedListener(accept);
    } catch (e) {
      sub = null;
    }
    try {
      if (notifications.getLastNotificationResponse) {
        const last = notifications.getLastNotificationResponse();
        if (last) accept(last);
      } else if (notifications.getLastNotificationResponseAsync) {
        notifications.getLastNotificationResponseAsync().then((last) => last && accept(last), () => {});
      }
    } catch (e) {
      // unavailable (web / old build)
    }
  }

  function stop() {
    try {
      sub?.remove();
    } catch (e) {
      // ignore
    }
    sub = null;
  }

  function setContext(next) {
    const wasSignedIn = Boolean(ctx.userId);
    ctx = { ...ctx, ...next };
    // Signed out: forget a tap that was waiting for the previous account.
    if (wasSignedIn && !ctx.userId) pending = null;
    return flush();
  }

  return { start, stop, accept, flush, setContext, hasPending: () => Boolean(pending) };
}

// ── Permission ───────────────────────────────────────────────────────────

export const ANDROID_IMPORTANCE_NONE = 2; // expo AndroidImportance.NONE

// AsyncStorage flag: "1" once the app has shown the permission prompt (or seen
// notifications granted), i.e. a later "denied" is the user's choice.
export const PERMISSION_ASKED_KEY = "notifications_permission_asked_v1";

/**
 * True only when reminders can't be shown because the user turned them off
 * (they should enable them in Settings). Never true while undetermined.
 *   perm: Notifications.getPermissionsAsync() result
 *   channelImportance: importance of the reminder channel (Android), if known
 *   askedBefore: the app has prompted before / seen them granted (PERMISSION_ASKED_KEY)
 * Note: on Android 13+ expo reports status "denied" even before the first
 * prompt (notifications are off until granted), with canAskAgain true - so
 * there "denied" only counts once the user has actually been asked (or
 * notifications were granted earlier and then switched off in Settings, which
 * leaves canAskAgain true as well).
 */
export function isNotificationsBlocked(perm, { platform = "android", channelImportance = null, askedBefore = false } = {}) {
  if (!perm || typeof perm !== "object") return false;
  const provisional = perm.ios?.status === 3;
  if (perm.granted || provisional) {
    // Allowed app-wide, but the user switched this reminder channel off.
    return platform === "android" && channelImportance === ANDROID_IMPORTANCE_NONE;
  }
  if (perm.status === "undetermined") return false;
  if (perm.canAskAgain === false) return true;
  return perm.status === "denied" && (platform === "ios" || askedBefore === true);
}

// ── Throttled runner ─────────────────────────────────────────────────────

/**
 * Wrap `run(key)` so it runs at most once per `intervalMs` for the same key
 * and never while a previous run is still in flight.
 *   trigger(key)                 -> Promise<boolean> (false = skipped)
 *   trigger(key, { force: true }) bypasses the interval; waits for (never
 *                                 overlaps) an in-flight run
 */
export function createThrottledRunner(run, { intervalMs = 5 * 60 * 1000, now = () => Date.now() } = {}) {
  let lastAt = -Infinity;
  let lastKey = null;
  let inFlight = null;

  function trigger(key, { force = false } = {}) {
    if (!key) return Promise.resolve(false);
    if (inFlight) {
      if (!force) return Promise.resolve(false);
      return inFlight.then(() => trigger(key, { force: true }));
    }
    const t = now();
    if (!force && key === lastKey && t - lastAt < intervalMs) return Promise.resolve(false);
    lastAt = t;
    lastKey = key;
    inFlight = Promise.resolve()
      .then(() => run(key))
      .then(
        () => true,
        () => true
      )
      .finally(() => {
        inFlight = null;
      });
    return inFlight;
  }

  trigger.reset = () => {
    lastAt = -Infinity;
    lastKey = null;
  };
  trigger.isRunning = () => Boolean(inFlight);
  return trigger;
}
