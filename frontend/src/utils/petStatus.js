// One place for a pet's status badges, so Home, Pet health and the pet
// profile always agree. Pure JS (no React Native imports).
//
//   petCheckStatus(history)            -> health check badge for one pet
//   needsAttention(v)                  -> vaccine item that counts as "due"
//   petVaccineStatus(upcoming, petId)  -> vaccine badge for one pet
//   vaccineSummary(upcoming, petId)    -> one line for the Vaccinations row
//
// `upcoming` is the list from GET /vaccinations/upcoming (overdue, due within
// 30 days, and core vaccines never started). `history` is a pet's AI checks,
// newest first.

// Supabase JSONB normally arrives as an object, but tolerate JSON strings.
const parseResult = (raw) => {
  if (raw == null) return null;
  if (typeof raw === "object") return raw;
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" ? parsed : null;
    } catch {
      return null;
    }
  }
  return null;
};

// 0-1 or 0-100 -> 0-100 (or null).
const toPercent = (value) => {
  const n = Number(value);
  if (value == null || value === "" || !Number.isFinite(n)) return null;
  return Math.max(0, Math.min(100, n <= 1 ? n * 100 : n));
};

// An eye result below this confidence is a hint, not a reason to see a vet.
export const SEE_A_VET_CONFIDENCE = 70;

// `tone` is a pastel name for <Badge tone>. null means neutral (grey).
export const PET_CHECK_STATUS = {
  none: { key: "none", label: "No checks yet", tone: null, icon: "scan-outline" },
  vet: { key: "vet", label: "See a vet", tone: "rose", icon: "medkit" },
  watch: { key: "watch", label: "Keep an eye on it", tone: "butter", icon: "eye-outline" },
  attention: { key: "attention", label: "Needs attention", tone: "butter", icon: "alert-circle" },
  well: { key: "well", label: "Looks well", tone: "mint", icon: "heart" },
};

/** Props for <Badge> from a status above: a pastel tone, or the grey status look. */
export const statusBadgeProps = (s) => (s?.tone ? { tone: s.tone } : { status: "closed" });

const startsWith = (h, prefix) => String(h?.prediction_type || "").startsWith(prefix);

/** Health check badge for one pet, from its checks (newest first). */
export function petCheckStatus(history) {
  const list = Array.isArray(history) ? history : [];
  if (list.length === 0) return PET_CHECK_STATUS.none;

  const eye = list.find((h) => startsWith(h, "eye_disease"));
  const eyeResult = parseResult(eye?.result);
  const disease = String(eyeResult?.disease || "").trim().toLowerCase();
  if (disease && disease !== "healthy") {
    const conf = toPercent(eye?.confidence ?? eyeResult?.confidence);
    return conf != null && conf >= SEE_A_VET_CONFIDENCE ? PET_CHECK_STATUS.vet : PET_CHECK_STATUS.watch;
  }

  const mood = list.find((h) => startsWith(h, "emotion"));
  const emotion = String(parseResult(mood?.result)?.emotion || "").trim().toLowerCase();
  if (emotion === "angry" || emotion === "distressed") return PET_CHECK_STATUS.attention;

  return PET_CHECK_STATUS.well;
}

// ── Vaccines ─────────────────────────────────────────────────────────────────

/** Overdue, due soon or not started. "Upcoming" items are only coming up. */
export const needsAttention = (v) => !!v && v.status !== "upcoming";
export const comingUp = (v) => !!v && v.status === "upcoming";

// Per-pet vaccine badge. The label says it is about vaccines; `short` fits
// the narrow pet cards on Home.
export const PET_VACCINE_STATUS = {
  overdue: { label: "Vaccine overdue", short: "Overdue", tone: "rose", icon: "alert-circle" },
  due: { label: "Vaccine due", short: "Vaccine due", tone: "butter", icon: "medkit" },
  ok: { label: "Vaccines up to date", short: "Vaccines OK", tone: "mint", icon: "checkmark-circle" },
};

const itemsFor = (upcoming, petId) =>
  (Array.isArray(upcoming) ? upcoming : []).filter((v) => v && String(v.pet_id) === String(petId));

/** Vaccine badge for one pet, or null while the list hasn't loaded. */
export function petVaccineStatus(upcoming, petId) {
  if (!Array.isArray(upcoming)) return null;
  const items = itemsFor(upcoming, petId);
  if (items.some((v) => v.status === "overdue")) return PET_VACCINE_STATUS.overdue;
  if (items.some(needsAttention)) return PET_VACCINE_STATUS.due;
  return PET_VACCINE_STATUS.ok;
}

// "Rabies, FVRCP" or "Rabies, FVRCP +2 more".
const names = (items) => {
  const shown = items.slice(0, 2).map((v) => v.vaccine_name).filter(Boolean).join(", ");
  return items.length > 2 ? `${shown} +${items.length - 2} more` : shown;
};

// "2026-01-12" -> "12 Jan".
const shortDate = (ymd) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(ymd || ""));
  if (!m) return "";
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return d.toLocaleDateString(undefined, { day: "numeric", month: "short" });
};

/**
 * One line about a pet's vaccines: "1 overdue: Rabies", "2 due: Rabies, FVRCP",
 * "Next: Rabies on 12 Jan" or "All up to date". null while the list hasn't loaded.
 */
export function vaccineSummary(upcoming, petId) {
  if (!Array.isArray(upcoming)) return null;
  const items = itemsFor(upcoming, petId);
  const overdue = items.filter((v) => v.status === "overdue");
  if (overdue.length) return `${overdue.length} overdue: ${names(overdue)}`;
  const due = items.filter(needsAttention);
  if (due.length) return `${due.length} due: ${names(due)}`;
  const next = items.filter(comingUp)[0];
  if (next) {
    const when = shortDate(next.next_due_date);
    return when ? `Next: ${next.vaccine_name} on ${when}` : `Next: ${next.vaccine_name}`;
  }
  return "All up to date";
}
