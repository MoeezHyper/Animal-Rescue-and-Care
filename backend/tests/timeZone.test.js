// utils/timeZone.js and the zone-aware utils/slots.js: Asia/Karachi stays
// byte-identical to the old fixed UTC+05:00 code, other zones follow daylight
// saving (gaps, repeated hours, 23 and 25 hour days).
const test = require('node:test');
const assert = require('node:assert/strict');
const tz = require('../utils/timeZone');
const slots = require('../utils/slots');

const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const pad = (n) => String(n).padStart(2, '0');

// The old fixed-offset implementation (before per-vet zones), for comparison.
const OLD = {
  clinicToEpoch: (dateStr, minutes) => {
    const [y, m, d] = dateStr.split('-').map(Number);
    return Date.UTC(y, m - 1, d, 0, minutes) - 300 * MIN;
  },
  epochToClinic: (ms) => {
    const local = new Date(ms + 300 * MIN);
    return {
      date: `${local.getUTCFullYear()}-${pad(local.getUTCMonth() + 1)}-${pad(local.getUTCDate())}`,
      minutes: local.getUTCHours() * 60 + local.getUTCMinutes(),
      seconds: local.getUTCSeconds(),
      ms: local.getUTCMilliseconds(),
    };
  },
  toClinicIso: (ms) => new Date(ms + 300 * MIN).toISOString().slice(0, 19) + '+05:00',
};
OLD.clinicDayRange = (dateStr) => {
  const start = OLD.clinicToEpoch(dateStr, 0);
  return { start, end: start + 24 * HOUR };
};

const datesOf2026 = () => {
  const out = [];
  for (let m = 1; m <= 12; m += 1) for (const d of [1, 15, 28]) out.push(`2026-${pad(m)}-${pad(d)}`);
  return out;
};

test('Asia/Karachi: identical to the old fixed UTC+05:00 code for every 2026 date', () => {
  for (const date of datesOf2026()) {
    for (const minutes of [0, 1, 299, 300, 540, 1020, 1439]) {
      const ms = slots.clinicToEpoch(date, minutes);
      assert.equal(ms, OLD.clinicToEpoch(date, minutes), `${date} ${minutes}`);
      assert.equal(slots.clinicToEpoch(date, minutes, 'Asia/Karachi'), ms);
      assert.equal(slots.toClinicIso(ms), OLD.toClinicIso(ms));
      assert.deepEqual(slots.epochToClinic(ms + 1234), OLD.epochToClinic(ms + 1234));
    }
    assert.deepEqual(slots.clinicDayRange(date), OLD.clinicDayRange(date));
    const noon = OLD.clinicToEpoch(date, 12 * 60);
    assert.equal(slots.clinicToday(noon), date);
    assert.equal(tz.todayIn('Asia/Karachi', noon), date);
  }
  assert.equal(tz.offsetMinutesAt('Asia/Karachi', Date.now()), 300);
  assert.equal(tz.offsetMinutesAt('UTC', Date.now()), 0);
});

test('Asia/Karachi: generateSlots output is unchanged', () => {
  const availability = [
    { day_of_week: 1, start_time: '09:00:00', end_time: '12:00:00', slot_minutes: 30 },
    { day_of_week: 1, start_time: '14:00', end_time: '17:00', slot_minutes: 45 },
    { day_of_week: 2, start_time: '00:00', end_time: '23:59', slot_minutes: 60 },
  ];
  const date = '2026-03-02'; // Monday
  const booked = [{ id: 'a', appointment_date: OLD.toClinicIso(OLD.clinicToEpoch(date, 600)), duration_minutes: 30, status: 'confirmed' }];
  const now = Date.UTC(2026, 0, 1);
  const got = slots.generateSlots(date, availability, booked, { now });
  const expected = [];
  for (const [from, to, step] of [[540, 720, 30], [840, 1020, 45]]) {
    for (let t = from; t + step <= to; t += step) {
      const start = OLD.clinicToEpoch(date, t);
      if (t === 600) continue;
      expected.push({ start: OLD.toClinicIso(start), end: OLD.toClinicIso(start + step * MIN), time: `${pad(Math.floor(t / 60))}:${pad(t % 60)}`, slot_minutes: step });
    }
  }
  assert.deepEqual(got, expected);
  assert.deepEqual(slots.generateSlots(date, availability, booked, { now, timeZone: 'Asia/Karachi' }), expected);
});

test('isValidTimeZone: IANA names only', () => {
  for (const ok of ['Asia/Karachi', 'Europe/London', 'America/Argentina/Buenos_Aires', 'UTC', 'Etc/GMT+5', 'Asia/Kolkata']) {
    assert.equal(tz.isValidTimeZone(ok), true, ok);
  }
  for (const bad of ['', 'Mars/Base', 'Europe/London; DROP', '../etc/passwd', 'x'.repeat(65), null, 42, '+05:00', ' Europe/London']) {
    assert.equal(tz.isValidTimeZone(bad), false, String(bad));
  }
  // An unknown zone falls back to Karachi instead of throwing.
  assert.equal(tz.offsetMinutesAt('Mars/Base', Date.now()), 300);
});

test('Europe/London: the spring-forward gap does not exist, later times are BST', () => {
  // 2027-03-28: clocks go from 01:00 GMT to 02:00 BST.
  assert.equal(tz.zonedToEpoch('Europe/London', '2027-03-28', 90), null);
  assert.equal(slots.clinicToEpoch('2027-03-28', 90, 'Europe/London'), null);
  const nine = tz.zonedToEpoch('Europe/London', '2027-03-28', 540);
  assert.equal(new Date(nine).toISOString(), '2027-03-28T08:00:00.000Z');
  assert.equal(tz.toZonedIso('Europe/London', nine), '2027-03-28T09:00:00+01:00');
  assert.equal(tz.toZonedIso('Europe/London', tz.zonedToEpoch('Europe/London', '2027-01-11', 540)), '2027-01-11T09:00:00+00:00');
  const day = tz.dayRangeIn('Europe/London', '2027-03-28');
  assert.equal((day.end - day.start) / HOUR, 23);
  assert.equal(new Date(day.start).toISOString(), '2027-03-28T00:00:00.000Z');
});

test('America/New_York: the repeated autumn hour maps to the earlier instant; 25 hour day', () => {
  // 2026-11-01: 01:00-02:00 happens twice (EDT, then EST).
  const e = tz.zonedToEpoch('America/New_York', '2026-11-01', 90);
  assert.equal(new Date(e).toISOString(), '2026-11-01T05:30:00.000Z');
  assert.equal(tz.toZonedIso('America/New_York', e), '2026-11-01T01:30:00-04:00');
  assert.equal(tz.toZonedIso('America/New_York', e + HOUR), '2026-11-01T01:30:00-05:00');
  const day = tz.dayRangeIn('America/New_York', '2026-11-01');
  assert.equal((day.end - day.start) / HOUR, 25);
});

test('toZonedIso: real offsets, including half hours and the US west coast in both seasons', () => {
  assert.equal(tz.toZonedIso('America/Los_Angeles', Date.UTC(2026, 6, 1, 17)), '2026-07-01T10:00:00-07:00');
  assert.equal(tz.toZonedIso('America/Los_Angeles', Date.UTC(2026, 0, 15, 17)), '2026-01-15T09:00:00-08:00');
  assert.equal(tz.toZonedIso('Asia/Kolkata', Date.UTC(2026, 0, 1, 0)), '2026-01-01T05:30:00+05:30');
  assert.equal(tz.toZonedIso('Asia/Kathmandu', Date.UTC(2026, 0, 1, 0)), '2026-01-01T05:45:00+05:45');
  assert.equal(tz.toZonedIso('UTC', Date.UTC(2026, 0, 1, 0)), '2026-01-01T00:00:00+00:00');
  assert.equal(tz.offsetLabel(-210), '-03:30');
});

test('todayIn: the date changes at local midnight (Pacific/Auckland, America/Los_Angeles)', () => {
  // 2026-06-01 11:59 UTC = 23:59 in Auckland (NZST, +12); 12:00 UTC = next day.
  assert.equal(tz.todayIn('Pacific/Auckland', Date.UTC(2026, 5, 1, 11, 59)), '2026-06-01');
  assert.equal(tz.todayIn('Pacific/Auckland', Date.UTC(2026, 5, 1, 12, 0)), '2026-06-02');
  // 2026-06-01 06:59 UTC = 23:59 on 31 May in Los Angeles (PDT, -7).
  assert.equal(tz.todayIn('America/Los_Angeles', Date.UTC(2026, 5, 1, 6, 59)), '2026-05-31');
  assert.equal(tz.todayIn('America/Los_Angeles', Date.UTC(2026, 5, 1, 7, 0)), '2026-06-01');
  assert.equal(slots.clinicToday(Date.UTC(2026, 5, 1, 12, 0), 'Pacific/Auckland'), '2026-06-02');
  assert.equal(tz.partsIn('Pacific/Auckland', Date.UTC(2026, 5, 1, 12, 0)).dow, 2); // Tuesday
});

test('startOfMonthIn and a zone whose DST starts at midnight', () => {
  assert.equal(new Date(tz.startOfMonthIn('Europe/London', Date.UTC(2026, 6, 15))).toISOString(), '2026-06-30T23:00:00.000Z');
  assert.equal(tz.startOfMonthIn('Asia/Karachi', Date.UTC(2026, 6, 15)), Date.UTC(2026, 6, 1) - 5 * HOUR);
  // Chile skips 00:00-01:00 on 2026-09-06: the day starts at 01:00 local.
  const day = tz.dayRangeIn('America/Santiago', '2026-09-06');
  assert.equal(tz.toZonedIso('America/Santiago', day.start), '2026-09-06T01:00:00-03:00');
  assert.equal((day.end - day.start) / HOUR, 23);
});

test('generateSlots for a London vet: wall-clock hours in winter and summer, gap skipped', () => {
  const every = [0, 1, 2, 3, 4, 5, 6].map((d) => ({ day_of_week: d, start_time: '09:00', end_time: '11:00', slot_minutes: 60 }));
  const now = Date.UTC(2026, 0, 1);
  const winter = slots.generateSlots('2027-01-11', every, [], { now, timeZone: 'Europe/London' });
  assert.deepEqual(winter.map((s) => s.start), ['2027-01-11T09:00:00+00:00', '2027-01-11T10:00:00+00:00']);
  const summer = slots.generateSlots('2027-07-12', every, [], { now, timeZone: 'Europe/London' });
  assert.deepEqual(summer.map((s) => s.start), ['2027-07-12T09:00:00+01:00', '2027-07-12T10:00:00+01:00']);
  assert.equal(Date.parse(summer[0].start), Date.UTC(2027, 6, 12, 8));

  // Night shift across the 01:00 -> 02:00 jump: 01:00 and 01:30 do not exist.
  const night = [{ day_of_week: 0, start_time: '00:00', end_time: '03:00', slot_minutes: 30 }];
  const gap = slots.generateSlots('2027-03-28', night, [], { now, timeZone: 'Europe/London' });
  assert.deepEqual(gap.map((s) => s.time), ['00:00', '02:00', '02:30']);
  assert.equal(gap[1].start, '2027-03-28T02:00:00+01:00');

  // A booked London slot is taken out; findFreeSlot accepts a free one.
  const booked = [{ id: 'b', appointment_date: winter[0].start, duration_minutes: 60, status: 'pending' }];
  assert.deepEqual(slots.generateSlots('2027-01-11', every, booked, { now, timeZone: 'Europe/London' }).map((s) => s.time), ['10:00']);
  assert.equal(slots.findFreeSlot(winter[1].start, every, booked, { now, timeZone: 'Europe/London' }).ok, true);
  assert.equal(slots.findFreeSlot(winter[0].start, every, booked, { now, timeZone: 'Europe/London' }).ok, false);
});

test('generateSlots for a New York vet on the autumn change day: no duplicate slots', () => {
  const night = [{ day_of_week: 0, start_time: '00:00', end_time: '03:00', slot_minutes: 30 }];
  const got = slots.generateSlots('2026-11-01', night, [], { now: Date.UTC(2026, 0, 1), timeZone: 'America/New_York' });
  const starts = got.map((s) => Date.parse(s.start));
  assert.equal(new Set(starts).size, starts.length);
  assert.deepEqual(got.map((s) => s.time), ['00:00', '00:30', '01:00', '01:30', '02:00', '02:30']);
  assert.equal(got[2].start, '2026-11-01T01:00:00-04:00');
  assert.equal(got[4].start, '2026-11-01T02:00:00-05:00');
});
