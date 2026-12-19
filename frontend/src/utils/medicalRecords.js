// Shared helpers for Module 7 (Automated Medical Records / OCR).

export const RECORD_TYPES = [
  { key: "Checkup", emoji: "🩺" },
  { key: "Vaccination", emoji: "💉" },
  { key: "Lab Report", emoji: "🧪" },
  { key: "Prescription", emoji: "💊" },
  { key: "Surgery", emoji: "🏥" },
  { key: "Other", emoji: "📄" },
];

export const recordEmoji = (type) =>
  RECORD_TYPES.find((t) => t.key.toLowerCase() === String(type || "").toLowerCase())?.emoji || "📄";

// Simple text fields shown (and editable) on the detail screen, in display order.
export const TEXT_FIELDS = [
  { key: "pet_name", label: "Pet Name" },
  { key: "species", label: "Species" },
  { key: "breed", label: "Breed" },
  { key: "age", label: "Age" },
  { key: "sex", label: "Sex" },
  { key: "weight", label: "Weight" },
  { key: "owner_name", label: "Owner" },
  { key: "clinic_name", label: "Clinic" },
  { key: "symptoms", label: "Symptoms", multiline: true },
  { key: "diagnosis", label: "Diagnosis", multiline: true },
  { key: "follow_up_date", label: "Follow-up Date", placeholder: "YYYY-MM-DD" },
  { key: "follow_up", label: "Follow-up" },
  { key: "notes", label: "Notes", multiline: true },
];

// Whether the text of the vet report could be read. Names: Read, Couldn't read,
// Filled in by hand (badges are upper case like every other badge).
export const OCR_STATUS = {
  completed: { label: "READ", name: "Read", status: "completed" },
  failed: { label: "COULDN'T READ", name: "Couldn't read", status: "failed" },
  manual: { label: "FILLED IN BY HAND", name: "Filled in by hand", status: "pending" },
};

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const FULL_MONTHS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

/** "2026-03-14" -> "14 Mar 2026" (parsed manually so time zones never shift the day). */
export const formatDate = (iso) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || ""));
  if (!m) return iso || "";
  return `${Number(m[3])} ${MONTHS[Number(m[2]) - 1] || ""} ${m[1]}`;
};

export const isIsoDate = (value) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value || ""));
  if (!m) return false;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.getUTCMonth() === Number(m[2]) - 1 && d.getUTCDate() === Number(m[3]);
};

/** Local calendar date (YYYY-MM-DD) of a UTC timestamp - slicing the ISO string would give the UTC day. */
const localDay = (ts) => {
  const d = new Date(ts);
  if (!ts || Number.isNaN(d.getTime())) return "";
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

/** Date used to place a record in the timeline: visit date (calendar date), else local upload date. */
export const recordDate = (record) => record.visit_date || localDay(record.created_at);

/** Group records (already sorted newest first) into [{ title: 'March 2026', data: [...] }]. */
export const groupByMonth = (records) => {
  const sorted = [...records].sort((a, b) => {
    const d = recordDate(b).localeCompare(recordDate(a));
    return d !== 0 ? d : String(b.created_at || "").localeCompare(String(a.created_at || ""));
  });
  const groups = [];
  sorted.forEach((r) => {
    const m = /^(\d{4})-(\d{2})/.exec(recordDate(r));
    const title = m ? `${FULL_MONTHS[Number(m[2]) - 1]} ${m[1]}` : "Undated";
    let group = groups[groups.length - 1];
    if (!group || group.title !== title) {
      group = { title, data: [] };
      groups.push(group);
    }
    group.data.push(r);
  });
  return groups;
};

/** Structured data without internal keys (e.g. _meta from the OCR service). */
export const visibleStructured = (structured) => {
  if (!structured || typeof structured !== "object") return {};
  return Object.fromEntries(Object.entries(structured).filter(([k]) => !k.startsWith("_")));
};

export const formatMedication = (m) => {
  if (!m || typeof m !== "object") return String(m || "");
  return [m.name, m.dosage, m.frequency, m.duration && `for ${m.duration}`].filter(Boolean).join(" · ");
};

/** Medications <-> editable text, one per line: "name | dosage | frequency | duration". */
export const medsToText = (meds) =>
  (Array.isArray(meds) ? meds : [])
    .map((m) => [m.name, m.dosage, m.frequency, m.duration].map((v) => v || "").join(" | ").replace(/( \| )+$/, ""))
    .join("\n");

export const textToMeds = (text) =>
  String(text || "")
    .split("\n")
    .map((line) => line.split("|").map((p) => p.trim()))
    .filter((parts) => parts[0])
    .map(([name, dosage, frequency, duration]) => {
      const med = { name };
      if (dosage) med.dosage = dosage;
      if (frequency) med.frequency = frequency;
      if (duration) med.duration = duration;
      return med;
    });

export const labsToText = (labs) =>
  Object.entries(labs && typeof labs === "object" ? labs : {})
    .map(([k, v]) => `${k}: ${v}`)
    .join("\n");

export const textToLabs = (text) => {
  const out = {};
  String(text || "")
    .split("\n")
    .forEach((line) => {
      const idx = line.indexOf(":");
      if (idx > 0) {
        const key = line.slice(0, idx).trim();
        const value = line.slice(idx + 1).trim();
        if (key && value) out[key] = value;
      }
    });
  return out;
};

export const isPdfRecord = (record) =>
  record?.file_type === "application/pdf" || /\.pdf($|\?)/i.test(record?.document_url || "");
