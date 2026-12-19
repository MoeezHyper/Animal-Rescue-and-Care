/**
 * Standard vaccination schedules for dogs and cats (Module 10).
 *
 * Based on the WSAVA (2024) and AAHA/AAFP canine & feline vaccination
 * guidelines, simplified for pet owners. Rabies is treated as a yearly core
 * vaccine because rabies is endemic in Pakistan and most local clinics give
 * it annually. This is guidance only - the vet's own plan always wins, which
 * is why a record's own `next_due_date` overrides anything computed here.
 *
 * How a vaccine's "primary course" works
 * --------------------------------------
 *  • Puppy/kitten course (first recorded dose given before the last window):
 *      a dose is given in each `series` window (ages in weeks), repeated every
 *      `seriesIntervalWeeks` until a dose is given at or after the start of the
 *      last window. Then one `firstBoosterMonths` booster, then every
 *      `boosterMonths`.
 *  • Adult course (first dose at an older age, or the pet's age is unknown):
 *      `adultDoses` doses `adultIntervalWeeks` apart, then the same boosters.
 *
 * All dates are calendar dates (YYYY-MM-DD). The caller passes `today` in the
 * user's own time zone (Asia/Karachi when unknown) and the user's `country`,
 * which picks the rabies rules (see rulesFor below).
 */
const { RABIES_NOT_ROUTINE } = require('./region');

// ── Schedule table ───────────────────────────────────────────────────────────
// series:             age windows (weeks) for the puppy/kitten doses
// seriesIntervalWeeks gap between puppy/kitten doses
// adultDoses / adultIntervalWeeks: course for a pet first vaccinated as an adult
// firstBoosterMonths: booster after the primary course is complete
// boosterMonths:      every booster after that
// match:              regexes tested against the normalised vaccine name
//                     (lower-case, letters+digits only) to recognise records
const VACCINE_SCHEDULES = {
  dog: [
    {
      key: 'dhpp',
      name: 'DHPP',
      fullName: 'Distemper, Hepatitis (Adenovirus), Parvovirus, Parainfluenza',
      core: true,
      series: [{ minWeeks: 6, maxWeeks: 8 }, { minWeeks: 10, maxWeeks: 12 }, { minWeeks: 14, maxWeeks: 16 }],
      seriesIntervalWeeks: 4,
      adultDoses: 1,
      adultIntervalWeeks: 4,
      firstBoosterMonths: 12,
      boosterMonths: 36,
      description: '3 puppy doses at 6–8, 10–12 and 14–16 weeks, booster after 1 year, then every 3 years.',
      // dhp also covers Nobivac DHP / DHPPi; C3 / C5 are the Australian names
      // (not a brand ending in "vac" plus a number, like Rabvac 3).
      match: [/dhpp/, /dapp/, /da2pp/, /dhlpp/, /distemper/, /parvo/, /[5-8]in1/,
        /dhp/, /(?<!va)c[35]$/, /vanguard/, /canigen/, /eurican/, /duramune/],
    },
    {
      key: 'rabies',
      name: 'Rabies',
      fullName: 'Rabies',
      core: true,
      series: [{ minWeeks: 12, maxWeeks: 16 }],
      seriesIntervalWeeks: 4,
      adultDoses: 1,
      adultIntervalWeeks: 4,
      firstBoosterMonths: 12,
      boosterMonths: 12,
      description: 'First dose at 12–16 weeks, then every year.',
      match: [/rabi/, /rabvac/, /imrab/, /defensor/],
    },
    {
      key: 'leptospirosis',
      name: 'Leptospirosis',
      fullName: 'Leptospirosis',
      core: false,
      series: [{ minWeeks: 8, maxWeeks: 12 }, { minWeeks: 12, maxWeeks: 16 }],
      seriesIntervalWeeks: 4,
      adultDoses: 2,
      adultIntervalWeeks: 4,
      firstBoosterMonths: 12,
      boosterMonths: 12,
      description: 'Optional (recommended near water/livestock): 2 doses from 8 weeks, 2–4 weeks apart, then yearly.',
      match: [/lepto/, /dhlpp/, /dhppil/, /dhppl/, /dappl/, /[78]in1/, /l[24]$/, /nobivacl/],
    },
    {
      key: 'bordetella',
      name: 'Bordetella',
      fullName: 'Bordetella (Kennel Cough)',
      core: false,
      series: [{ minWeeks: 8, maxWeeks: 16 }],
      seriesIntervalWeeks: 4,
      adultDoses: 1,
      adultIntervalWeeks: 4,
      firstBoosterMonths: 12,
      boosterMonths: 12,
      description: 'Optional (boarding, grooming, dog parks): from 8 weeks, then yearly.',
      // C5 = C3 + parainfluenza + Bordetella; Nobivac KC; Bronchi-Shield.
      match: [/bordet/, /kennelcough/, /(?<!va)c5$/, /kc$/, /bronchi/],
    },
  ],
  cat: [
    {
      key: 'fvrcp',
      name: 'FVRCP',
      fullName: 'Feline Viral Rhinotracheitis, Calicivirus, Panleukopenia',
      core: true,
      series: [{ minWeeks: 6, maxWeeks: 8 }, { minWeeks: 10, maxWeeks: 12 }, { minWeeks: 14, maxWeeks: 16 }],
      seriesIntervalWeeks: 4,
      adultDoses: 2,
      adultIntervalWeeks: 4,
      firstBoosterMonths: 12,
      boosterMonths: 36,
      description: '3 kitten doses at 6–8, 10–12 and 14–16 weeks, booster after 1 year, then every 3 years.',
      match: [/fvrcp/, /fvrc/, /rcp/, /rhinotrach/, /calici/, /panleuk/, /tricat/, /[34]in1/,
        /f3$/, /feligen/, /crp/, /felocell/, /purevaxrcp/],
    },
    {
      key: 'rabies',
      name: 'Rabies',
      fullName: 'Rabies',
      core: true,
      series: [{ minWeeks: 12, maxWeeks: 16 }],
      seriesIntervalWeeks: 4,
      adultDoses: 1,
      adultIntervalWeeks: 4,
      firstBoosterMonths: 12,
      boosterMonths: 12,
      description: 'First dose at 12–16 weeks, then every year.',
      match: [/rabi/, /rabvac/, /imrab/, /defensor/],
    },
    {
      key: 'felv',
      name: 'FeLV',
      fullName: 'Feline Leukaemia Virus',
      core: false,
      series: [{ minWeeks: 8, maxWeeks: 12 }, { minWeeks: 12, maxWeeks: 16 }],
      seriesIntervalWeeks: 4,
      adultDoses: 2,
      adultIntervalWeeks: 4,
      firstBoosterMonths: 12,
      boosterMonths: 12,
      description: 'Optional (outdoor cats / multi-cat homes): 2 doses from 8 weeks, 3–4 weeks apart, then yearly.',
      match: [/felv/, /felineleuk/, /leukemia/, /leukaemia/],
    },
  ],
};

// Rabies wording outside Pakistan. Pakistan (and an unknown country) keeps the
// table above exactly.
const RABIES_OPTIONAL_DESCRIPTION = 'Not routinely needed where you live. Your pet needs it to travel abroad.';
const RABIES_ELSEWHERE_DESCRIPTION = 'First dose at 12 to 16 weeks, then every 1 to 3 years depending on the vaccine and local rules. Follow your vet.';

const countryCode = (country) => {
  const c = typeof country === 'string' ? country.trim().toUpperCase() : '';
  return /^[A-Z]{2}$/.test(c) ? c : null;
};

/**
 * The schedule entry as it applies in `country` (same object when nothing changes).
 * - No country or PK: unchanged.
 * - Rabies where it is not routine for this species: optional (core: false).
 * - Rabies anywhere else: still core, with wording that allows 1 to 3 year
 *   boosters (the yearly interval stays; a record's own next_due_date wins).
 */
const rulesFor = (entry, species, country) => {
  const c = countryCode(country);
  if (!c || c === 'PK' || entry.key !== 'rabies') return entry;
  if (RABIES_NOT_ROUTINE[species] && RABIES_NOT_ROUTINE[species].has(c)) {
    return { ...entry, core: false, description: RABIES_OPTIONAL_DESCRIPTION };
  }
  return { ...entry, description: RABIES_ELSEWHERE_DESCRIPTION };
};

/** The species' schedule for a country (see rulesFor). */
const schedulesFor = (species, country) =>
  (VACCINE_SCHEDULES[species] || []).map((entry) => rulesFor(entry, species, country));

const DUE_SOON_DAYS = 14; // ≤ 14 days → "due_soon"
const UPCOMING_DAYS = 30; // ≤ 30 days → "upcoming", beyond → "up_to_date"
const KARACHI_OFFSET_MIN = 5 * 60;

// ── Date helpers (pure calendar maths on YYYY-MM-DD, in UTC to dodge DST) ─────
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const isValidDate = (value) => {
  if (typeof value !== 'string' || !DATE_RE.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
};

const toDate = (s) => new Date(`${s}T00:00:00Z`);
const fmt = (d) => d.toISOString().slice(0, 10);

/** Today's calendar date in Pakistan (Asia/Karachi is a fixed UTC+5). */
const todayInKarachi = (now = new Date()) =>
  fmt(new Date(now.getTime() + KARACHI_OFFSET_MIN * 60 * 1000));

const addDays = (s, n) => {
  const d = toDate(s);
  d.setUTCDate(d.getUTCDate() + n);
  return fmt(d);
};

/** Add months, clamping to the month's last day (31 Jan + 1 month → 28/29 Feb). */
const addMonths = (s, n) => {
  const d = toDate(s);
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + n);
  const lastDay = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, lastDay));
  return fmt(d);
};

const daysBetween = (from, to) => Math.round((toDate(to) - toDate(from)) / 86400000);

// ── Pet helpers ──────────────────────────────────────────────────────────────
const normaliseName = (name) => String(name || '').toLowerCase().replace(/[^a-z0-9]/g, '');

const speciesOf = (pet) => {
  const s = String(pet?.species || '').toLowerCase();
  if (/dog|pupp|canine/.test(s)) return 'dog';
  if (/cat|kitten|feline/.test(s)) return 'cat';
  return null;
};

/**
 * Estimated birth date. `age_years` is what the owner typed when the profile
 * was created, so the pet has aged since `created_at`.
 * Returns null when the age is unknown.
 */
const estimateBirthDate = (pet, today) => {
  const age = pet?.age_years;
  if (age === null || age === undefined || age === '' || Number.isNaN(Number(age)) || Number(age) < 0) return null;
  let ref = today;
  if (pet.created_at) {
    const created = todayInKarachi(new Date(pet.created_at));
    if (isValidDate(created) && created <= today) ref = created;
  }
  return addDays(ref, -Math.round(Number(age) * 365.25));
};

const ageInWeeks = (birth, on) => (birth ? daysBetween(birth, on) / 7 : null);

/** Which schedule entries does a vaccine name belong to? (combination shots match several) */
const matchVaccineKeys = (vaccineName, species) => {
  const n = normaliseName(vaccineName);
  if (!n) return [];
  const list = species ? VACCINE_SCHEDULES[species] : [...VACCINE_SCHEDULES.dog, ...VACCINE_SCHEDULES.cat];
  return [...new Set(list.filter((v) => v.match.some((re) => re.test(n))).map((v) => v.key))];
};

const statusForDays = (days) => {
  if (days < 0) return 'overdue';
  if (days <= DUE_SOON_DAYS) return 'due_soon';
  if (days <= UPCOMING_DAYS) return 'upcoming';
  return 'up_to_date';
};

const windowLabel = (w) => `${w.minWeeks}–${w.maxWeeks} weeks`;

const sortRecordsAsc = (records) =>
  [...records]
    .filter((r) => isValidDate(r.administered_date))
    .sort((a, b) => (a.administered_date < b.administered_date ? -1
      : a.administered_date > b.administered_date ? 1
        : String(a.created_at || '').localeCompare(String(b.created_at || ''))));

/**
 * Next due date for one schedule entry from its dose history (ascending).
 * Ignores records' own next_due_date - the caller applies that override.
 * Returns { next_due_date, phase, dose_label }.
 */
const scheduleNextDue = (entry, doses, birth) => {
  const last = doses[doses.length - 1];
  const lastWin = entry.series[entry.series.length - 1];
  const firstAge = ageInWeeks(birth, doses[0].administered_date);
  const puppyCourse = firstAge !== null && firstAge < lastWin.minWeeks;
  const dosesGiven = Math.max(doses.length, ...doses.map((d) => Number(d.dose_number) || 0));

  let completedAt = -1; // index of the dose that completed the primary course
  if (puppyCourse) {
    completedAt = doses.findIndex((d) => ageInWeeks(birth, d.administered_date) >= lastWin.minWeeks);
  } else if (dosesGiven >= entry.adultDoses) {
    completedAt = Math.min(doses.length - 1, Math.max(0, entry.adultDoses - 1 - (dosesGiven - doses.length)));
  }

  if (completedAt === -1) {
    const interval = puppyCourse ? entry.seriesIntervalWeeks : entry.adultIntervalWeeks;
    return {
      next_due_date: addDays(last.administered_date, interval * 7),
      phase: puppyCourse ? 'puppy_series' : 'initial_series',
      dose_label: `Dose ${dosesGiven + 1} of primary course`,
    };
  }
  if (completedAt === doses.length - 1) {
    return {
      next_due_date: addMonths(last.administered_date, entry.firstBoosterMonths),
      phase: 'first_booster',
      dose_label: 'First booster',
    };
  }
  return {
    next_due_date: addMonths(last.administered_date, entry.boosterMonths),
    phase: 'booster',
    dose_label: entry.boosterMonths === 12 ? 'Yearly booster' : `Booster (every ${entry.boosterMonths / 12} years)`,
  };
};

const pickRecord = (r) => (r ? {
  id: r.id, administered_date: r.administered_date, next_due_date: r.next_due_date || null, dose_number: r.dose_number ?? null,
} : null);

/**
 * Compute the full schedule for a pet.
 * @param {object} pet      pets row ({ species, age_years, created_at, ... })
 * @param {Array}  records  vaccinations rows for that pet (any order)
 * @param {object} [opts]   { today: 'YYYY-MM-DD' (defaults to today in Karachi),
 *                            country: 'GB' (optional; picks the rabies rules) }
 */
const computeSchedule = (pet, records = [], opts = {}) => {
  const today = opts.today || todayInKarachi();
  const species = speciesOf(pet);
  const birth = estimateBirthDate(pet, today);
  const ageWeeks = ageInWeeks(birth, today);
  const sorted = sortRecordsAsc(records || []);
  const entries = species ? schedulesFor(species, opts.country) : [];
  const used = new Set();
  const items = [];

  for (const entry of entries) {
    const doses = sorted.filter((r) => matchVaccineKeys(r.vaccine_name, species).includes(entry.key));
    doses.forEach((r) => used.add(r.id));
    const base = {
      vaccine_key: entry.key,
      vaccine_name: entry.name,
      full_name: entry.fullName,
      core: entry.core,
      description: entry.description,
      doses_given: doses.length,
      last_given: null,
      last_record: null,
      next_due_date: null,
      next_due_source: null,
      days_until: null,
      status: 'not_started',
      phase: null,
      dose_label: null,
      note: null,
    };

    if (doses.length) {
      const last = doses[doses.length - 1];
      const computed = scheduleNextDue(entry, doses, birth);
      const fromRecord = isValidDate(last.next_due_date) ? last.next_due_date : null;
      const next = fromRecord || computed.next_due_date;
      const days = daysBetween(today, next);
      items.push({
        ...base,
        last_given: last.administered_date,
        last_record: pickRecord(last),
        next_due_date: next,
        next_due_source: fromRecord ? 'record' : 'schedule',
        days_until: days,
        status: statusForDays(days),
        phase: computed.phase,
        dose_label: computed.dose_label,
        note: !birth && !fromRecord ? 'Pet age unknown. Next dose estimated from the adult schedule.' : null,
      });
      continue;
    }

    // No records yet: use the pet's age.
    const first = entry.series[0];
    if (!birth) {
      items.push({ ...base, note: `Pet age unknown. Add your pet's age or ask your vet. Usually first given at ${windowLabel(first)}.` });
      continue;
    }
    const firstDue = addDays(birth, first.minWeeks * 7);
    if (firstDue > today) {
      const days = daysBetween(today, firstDue);
      items.push({
        ...base,
        next_due_date: firstDue,
        next_due_source: 'schedule',
        days_until: days,
        status: days <= DUE_SOON_DAYS ? 'due_soon' : 'upcoming',
        phase: 'puppy_series',
        dose_label: 'First dose',
        note: `First dose recommended at ${windowLabel(first)} of age.`,
      });
    } else {
      const lastWin = entry.series[entry.series.length - 1];
      items.push({
        ...base,
        phase: ageWeeks < lastWin.maxWeeks ? 'puppy_series' : 'initial_series',
        dose_label: 'First dose',
        note: entry.core
          ? `No record yet. Give the first dose as soon as possible (usually at ${windowLabel(first)}). Already vaccinated? Add the record.`
          : 'Optional vaccine. Ask your vet whether your pet needs it.',
      });
    }
  }

  // Records that don't belong to the standard schedule (e.g. Coronavirus, Giardia):
  // grouped by name, the latest one's next_due_date decides the status.
  const others = new Map();
  for (const r of sorted) {
    if (used.has(r.id)) continue;
    const k = normaliseName(r.vaccine_name) || 'unknown';
    if (!others.has(k)) others.set(k, []);
    others.get(k).push(r);
  }
  for (const [k, doses] of others) {
    const last = doses[doses.length - 1];
    const next = isValidDate(last.next_due_date) ? last.next_due_date : null;
    const days = next ? daysBetween(today, next) : null;
    items.push({
      vaccine_key: `other:${k}`,
      vaccine_name: last.vaccine_name,
      full_name: last.vaccine_name,
      core: false,
      description: 'Not part of the standard schedule.',
      doses_given: doses.length,
      last_given: last.administered_date,
      last_record: pickRecord(last),
      next_due_date: next,
      next_due_source: next ? 'record' : null,
      days_until: days,
      status: next ? statusForDays(days) : 'up_to_date',
      phase: null,
      dose_label: null,
      note: next ? null : 'No next due date recorded.',
    });
  }

  const summary = { overdue: 0, due_soon: 0, upcoming: 0, up_to_date: 0, not_started: 0 };
  items.forEach((i) => { summary[i.status] += 1; });

  return {
    today,
    species,
    supported: Boolean(species),
    age_known: Boolean(birth),
    estimated_birth_date: birth,
    age_weeks: ageWeeks === null ? null : Math.floor(ageWeeks),
    message: !species
      ? 'Standard schedules are available for dogs and cats only. Your recorded vaccines are still listed.'
      : !birth
        ? "Pet age unknown. Add your pet's age to get puppy/kitten dose dates."
        : null,
    items,
    summary,
  };
};

/**
 * Suggest the next due date (and dose number) for a dose about to be recorded.
 * `existing` = the pet's current records (the new dose is not among them).
 * Returns { vaccine_key, next_due_date, dose_number, dose_label } or nulls if
 * the vaccine isn't on the schedule.
 */
const suggestNextDue = (pet, existing, vaccineName, administeredDate, opts = {}) => {
  const species = speciesOf(pet);
  const keys = matchVaccineKeys(vaccineName, species);
  const none = { vaccine_key: null, next_due_date: null, dose_number: null, dose_label: null };
  if (!species || !keys.length || !isValidDate(administeredDate)) return none;

  const today = opts.today || todayInKarachi();
  const birth = estimateBirthDate(pet, today);
  // For a combination shot use its first match (e.g. DHLPP → DHPP).
  const entry = schedulesFor(species, opts.country).find((v) => v.key === keys[0]);
  const excludeId = opts.excludeId;
  const prior = sortRecordsAsc((existing || []).filter((r) => r.id !== excludeId
    && matchVaccineKeys(r.vaccine_name, species).includes(entry.key)
    && r.administered_date <= administeredDate));
  const doses = [...prior, { id: '__new__', administered_date: administeredDate, dose_number: opts.dose_number }];
  const next = scheduleNextDue(entry, doses, birth);
  return {
    vaccine_key: entry.key,
    next_due_date: next.next_due_date,
    dose_number: Math.min(10, prior.length + 1),
    dose_label: next.dose_label,
  };
};

module.exports = {
  VACCINE_SCHEDULES,
  RABIES_OPTIONAL_DESCRIPTION,
  RABIES_ELSEWHERE_DESCRIPTION,
  schedulesFor,
  DUE_SOON_DAYS,
  UPCOMING_DAYS,
  computeSchedule,
  suggestNextDue,
  matchVaccineKeys,
  speciesOf,
  estimateBirthDate,
  todayInKarachi,
  isValidDate,
  addDays,
  addMonths,
  daysBetween,
};
