// The viewer's region (utils/region.js), the auth middleware's user.region,
// and the vet endpoints with a per-vet time zone (migration 006), both before
// and after the migration.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const path = require('path');
const { startHarness } = require('./helpers/harness');
const region = require('../utils/region');
const { keys } = require('../utils/cacheKeys');

const id = () => crypto.randomUUID();

// ─── utils/region.js (no server) ────────────────────────────────────────────

const req = (headers = {}, user = null) => ({ headers, user });

test('resolveRegion: defaults when nothing is known (old app builds)', () => {
  const r = region.resolveRegion(req());
  assert.deepEqual(r, {
    timeZone: 'Asia/Karachi', timeZoneSource: 'default',
    country: 'PK', countrySource: 'default',
    currency: 'PKR', currencySource: 'default', rate: 1,
  });
  assert.equal(region.knownCountry(req()), null);
  assert.equal(region.resolveTimeZone(req()), 'Asia/Karachi');
});

test('resolveRegion: headers win over the account copy, which wins over defaults', () => {
  const account = { region: { country: 'AE', currency: 'AED', detected: 'AE', timeZone: 'Asia/Dubai' } };
  const fromAccount = region.resolveRegion(req({}, account));
  assert.equal(fromAccount.timeZone, 'Asia/Dubai');
  assert.equal(fromAccount.timeZoneSource, 'account');
  assert.equal(fromAccount.country, 'AE');
  assert.equal(fromAccount.countrySource, 'account');
  // The account has no exchange rate: amounts stay in PKR.
  assert.equal(fromAccount.currency, 'PKR');

  const headers = { 'x-timezone': 'Europe/London', 'x-region-country': 'gb', 'x-currency': 'GBP', 'x-currency-rate': '0.00266667' };
  const fromHeaders = region.resolveRegion(req(headers, account));
  assert.equal(fromHeaders.timeZone, 'Europe/London');
  assert.equal(fromHeaders.timeZoneSource, 'header');
  assert.equal(fromHeaders.country, 'GB');
  assert.equal(fromHeaders.countrySource, 'header');
  assert.equal(fromHeaders.currency, 'GBP');
  assert.equal(fromHeaders.rate, 0.00266667);
  assert.equal(region.knownCountry(req(headers)), 'GB');

  // Automatic country only (no manual choice): the detected one counts.
  assert.equal(region.resolveRegion(req({}, { region: { country: null, detected: 'NZ' } })).country, 'NZ');
});

test('resolveRegion: invalid headers are ignored, rate bounds are enforced', () => {
  const bad = region.resolveRegion(req({ 'x-timezone': 'Mars/Base', 'x-region-country': 'XX', 'x-currency': 'GBP' }));
  assert.equal(bad.timeZone, 'Asia/Karachi');
  assert.equal(bad.country, 'PK');
  assert.equal(bad.countrySource, 'default');
  assert.equal(bad.currency, 'PKR'); // no rate → PKR
  for (const rate of ['0', '-1', 'abc', '1001', 'Infinity', '']) {
    const r = region.resolveRegion(req({ 'x-currency': 'USD', 'x-currency-rate': rate }));
    assert.deepEqual([r.currency, r.rate], ['PKR', 1], rate);
  }
  const ok = region.resolveRegion(req({ 'x-currency': 'IDR', 'x-currency-rate': '59.1' }));
  assert.deepEqual([ok.currency, ok.rate], ['IDR', 59.1]);
  const pkr = region.resolveRegion(req({ 'x-currency': 'PKR', 'x-currency-rate': '5' }));
  assert.deepEqual([pkr.currency, pkr.rate], ['PKR', 1]);
  // Memoised on the request.
  const r1 = req({ 'x-timezone': 'Asia/Tokyo' });
  assert.equal(region.resolveRegion(r1), region.resolveRegion(r1));
});

test('sanitizeRegion keeps only well-formed values', () => {
  assert.equal(region.sanitizeRegion(null), null);
  assert.equal(region.sanitizeRegion('GB'), null);
  assert.equal(region.sanitizeRegion({}), null);
  assert.deepEqual(
    region.sanitizeRegion({ country: 'gb', currency: 'usd', detected: 'PK', timeZone: 'Europe/London', updatedAt: 'x', evil: 1 }),
    { country: 'GB', currency: 'USD', detected: 'PK', timeZone: 'Europe/London' },
  );
  assert.deepEqual(
    region.sanitizeRegion({ country: 'Britain', currency: 'pounds', detected: null, timeZone: 'nowhere' }),
    null,
  );
});

test('formatMoneyFor: PKR exactly as before, other currencies approximate', () => {
  const oldFormatRs = (n) => `Rs ${Number(n || 0).toLocaleString('en-PK', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;
  for (const v of [0, 1, 99.5, 100, 1500, 150000.25, 1234567, null, undefined, '2500']) {
    assert.equal(region.formatMoneyFor(v), oldFormatRs(v), String(v));
    assert.equal(region.formatMoneyFor(v, { currency: 'PKR', rate: 1 }), oldFormatRs(v));
  }
  assert.equal(region.formatMoneyFor(1500), 'Rs 1,500');
  assert.equal(region.formatMoneyFor(1500, { currency: 'GBP', rate: 1 / 375 }), '≈ £4.00');
  assert.equal(region.formatMoneyFor(150000, { currency: 'USD', rate: 1 / 281 }), '≈ $534');
  // A broken rate never shows a wrong foreign amount.
  assert.equal(region.formatMoneyFor(1500, { currency: 'GBP', rate: 0 }), 'Rs 1,500');
});

test('rules and cache keys', () => {
  assert.equal(region.RABIES_NOT_ROUTINE.dog.has('GB'), true);
  assert.equal(region.RABIES_NOT_ROUTINE.dog.has('JP'), false);
  assert.equal(region.RABIES_NOT_ROUTINE.cat.has('JP'), true);
  assert.equal(region.RABIES_NOT_ROUTINE.dog.has('PK'), false);
  assert.equal(region.isMonthFirst('US'), true);
  assert.equal(region.isMonthFirst('PK'), false);
  assert.equal(region.isMonthFirst(null), false);
  // Old 4-argument notification keys are unchanged.
  assert.equal(keys.notifications('u', 'user', null, 50), 'notif:u:user:default:50');
  const v = region.regionVariant(region.resolveRegion(req({ 'x-timezone': 'Europe/London' })));
  assert.equal(v, 'Europe/London|PK|PKR|1');
  assert.equal(keys.notifications('u', 'user', null, 50, v), `notif:u:user:default:50:${v}`);
});

// ─── Through the app ────────────────────────────────────────────────────────

const owner = { id: id(), email: 'owner@x.test', name: 'Olivia', role: 'user' };
const londonVet = { id: id(), email: 'london@x.test', name: 'Lucy', role: 'vet' };
const karachiVet = { id: id(), email: 'karachi@x.test', name: 'Kamran', role: 'vet' };
const travelling = {
  id: id(), email: 'travel@x.test', name: 'Tariq', role: 'user',
  user_metadata: { name: 'Tariq', region: { country: 'GB', currency: null, detected: 'PK', timeZone: 'Europe/London', updatedAt: '2026-12-01T00:00:00Z' } },
};
const users = [owner, londonVet, karachiVet, travelling];
const allDays = (vetId) => [0, 1, 2, 3, 4, 5, 6].map((d) => ({
  id: id(), vet_id: vetId, day_of_week: d, start_time: '09:00:00', end_time: '11:00:00', slot_minutes: 60,
}));

// A Monday in next January (GMT) and in next July (BST), always in the future.
const nextYear = new Date().getUTCFullYear() + 1;
const firstMonday = (month) => {
  for (let d = 1; d <= 7; d += 1) {
    const dt = new Date(Date.UTC(nextYear, month, d));
    if (dt.getUTCDay() === 1) return dt.toISOString().slice(0, 10);
  }
  return null;
};
const WINTER = firstMonday(0);
const SUMMER = firstMonday(6);

let h;
let cache;
let caps;

test.before(async () => {
  h = await startHarness();
  cache = require(path.join(__dirname, '..', 'utils', 'cache'));
  caps = require(path.join(__dirname, '..', 'utils', 'schemaCaps'));
});
test.after(async () => { await h.close(); });

const NOT_MIGRATED = { columns: { vet_profiles: ['time_zone'], street_reports: ['country_code'] } };

const seed = ({ migrated = true } = {}) => {
  cache.clear();
  h.fake.reset({
    users,
    vet_profiles: [
      { user_id: londonVet.id, clinic_name: 'Paws London', ...(migrated ? { time_zone: 'Europe/London' } : {}) },
      { user_id: karachiVet.id, clinic_name: 'Paws Karachi', ...(migrated ? { time_zone: null } : {}) },
    ],
    vet_availability: [...allDays(londonVet.id), ...allDays(karachiVet.id)],
  });
  caps.reset();
  if (!migrated) h.fake.hooks.missing = NOT_MIGRATED;
};

const startsOn = async (vet, date) => {
  const r = await h.get(`/api/vets/${vet.id}/slots?date=${date}`, owner);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body;
};

test('slots of a London vet are London wall-clock hours with the right offset in winter and summer', async () => {
  seed();
  const winter = await startsOn(londonVet, WINTER);
  assert.equal(winter.timezone, 'Europe/London');
  assert.deepEqual(winter.slots.map((s) => s.start), [`${WINTER}T09:00:00+00:00`, `${WINTER}T10:00:00+00:00`]);
  const summer = await startsOn(londonVet, SUMMER);
  assert.deepEqual(summer.slots.map((s) => s.start), [`${SUMMER}T09:00:00+01:00`, `${SUMMER}T10:00:00+01:00`]);

  // A vet without a zone keeps Pakistan time.
  const karachi = await startsOn(karachiVet, WINTER);
  assert.equal(karachi.timezone, 'Asia/Karachi');
  assert.deepEqual(karachi.slots.map((s) => s.start), [`${WINTER}T09:00:00+05:00`, `${WINTER}T10:00:00+05:00`]);

  const days = await h.get(`/api/vets/${londonVet.id}/slots?from=${SUMMER}&days=2`, owner);
  assert.equal(days.status, 200);
  assert.equal(days.body.timezone, 'Europe/London');
  assert.deepEqual(days.body.days.map((d) => d.date), [SUMMER, days.body.days[1].date]);

  const detail = await h.get(`/api/vets/${londonVet.id}`, owner);
  assert.equal(detail.body.timezone, 'Europe/London');
  assert.equal(detail.body.vet.time_zone, 'Europe/London');
  const list = await h.get('/api/vets', owner);
  const byId = Object.fromEntries(list.body.vets.map((v) => [v.id, v]));
  assert.equal(byId[londonVet.id].time_zone, 'Europe/London');
  assert.equal(byId[karachiVet.id].time_zone, 'Asia/Karachi');
});

test('before migration 006 every vet is Pakistan time and the zone is not offered', async () => {
  seed({ migrated: false });
  const winter = await startsOn(londonVet, WINTER);
  assert.equal(winter.timezone, 'Asia/Karachi');
  assert.deepEqual(winter.slots.map((s) => s.start), [`${WINTER}T09:00:00+05:00`, `${WINTER}T10:00:00+05:00`]);

  const mine = await h.get('/api/vets/me/availability', londonVet);
  assert.equal(mine.status, 200, JSON.stringify(mine.body));
  assert.equal(mine.body.timezone, 'Asia/Karachi');
  assert.equal(mine.body.time_zone_saved, false);
  assert.equal(mine.body.time_zone_supported, false);
  assert.equal(mine.body.availability.length, 7);

  // A zone sent anyway is ignored; the hours are still saved.
  const put = await h.put('/api/vets/me/availability', {
    availability: [{ day_of_week: 1, start_time: '10:00', end_time: '12:00', slot_minutes: 30 }],
    time_zone: 'Europe/London',
  }, londonVet);
  assert.equal(put.status, 200, JSON.stringify(put.body));
  assert.equal(put.body.time_zone_supported, false);
  assert.equal(put.body.timezone, 'Asia/Karachi');
  assert.equal(h.fake.db.vet_availability.filter((r) => r.vet_id === londonVet.id).length, 1);

  const profile = await h.get('/api/vets/me/profile', londonVet);
  assert.equal(profile.body.profile.time_zone, null);
  const saved = await h.put('/api/vets/me/profile', { clinic_name: 'Paws UK', time_zone: 'Europe/London' }, londonVet);
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.equal(h.fake.db.vet_profiles.find((p) => p.user_id === londonVet.id).clinic_name, 'Paws UK');
});

test('GET/PUT my availability with a time zone stores it (and creates the profile row if needed)', async () => {
  seed();
  h.fake.db.vet_profiles = h.fake.db.vet_profiles.filter((p) => p.user_id !== karachiVet.id);
  const before = await h.get('/api/vets/me/availability', karachiVet);
  assert.deepEqual(
    [before.body.timezone, before.body.time_zone_saved, before.body.time_zone_supported],
    ['Asia/Karachi', false, true],
  );

  const put = await h.put('/api/vets/me/availability', {
    availability: [{ day_of_week: 2, start_time: '09:00', end_time: '17:00', slot_minutes: 30 }],
    time_zone: 'America/Los_Angeles',
  }, karachiVet);
  assert.equal(put.status, 200, JSON.stringify(put.body));
  assert.deepEqual([put.body.timezone, put.body.time_zone_saved, put.body.time_zone_supported], ['America/Los_Angeles', true, true]);
  assert.equal(h.fake.db.vet_profiles.find((p) => p.user_id === karachiVet.id).time_zone, 'America/Los_Angeles');

  // The cached zone is dropped: slots follow at once.
  const tuesday = (() => {
    const d = new Date(Date.UTC(nextYear, 0, 1));
    while (d.getUTCDay() !== 2) d.setUTCDate(d.getUTCDate() + 1);
    return d.toISOString().slice(0, 10);
  })();
  const slots = await startsOn(karachiVet, tuesday);
  assert.equal(slots.timezone, 'America/Los_Angeles');
  assert.equal(slots.slots[0].start, `${tuesday}T09:00:00-08:00`);

  // Old app builds (no time_zone) keep the saved zone.
  const old = await h.put('/api/vets/me/availability', {
    availability: [{ day_of_week: 2, start_time: '10:00', end_time: '12:00', slot_minutes: 30 }],
  }, karachiVet);
  assert.equal(old.status, 200);
  assert.equal(old.body.timezone, 'America/Los_Angeles');
});

test('an invalid time zone is refused before the schedule is touched', async () => {
  seed();
  const r = await h.put('/api/vets/me/availability', {
    availability: [{ day_of_week: 1, start_time: '10:00', end_time: '12:00', slot_minutes: 30 }],
    time_zone: 'Mars/Base',
  }, londonVet);
  assert.equal(r.status, 400);
  assert.equal(r.body.message, 'Choose a valid time zone.');
  assert.equal(h.fake.db.vet_availability.filter((x) => x.vet_id === londonVet.id).length, 7);
  assert.equal(h.fake.db.vet_profiles.find((p) => p.user_id === londonVet.id).time_zone, 'Europe/London');
});

test('PUT my profile stores the phone zone only when none is saved, never overwrites', async () => {
  seed();
  const keep = await h.put('/api/vets/me/profile', { bio: 'Hi', time_zone: 'Asia/Dubai' }, londonVet);
  assert.equal(keep.status, 200, JSON.stringify(keep.body));
  assert.equal(h.fake.db.vet_profiles.find((p) => p.user_id === londonVet.id).time_zone, 'Europe/London');

  // The Karachi vet already has weekly hours (in Pakistan time): a profile save
  // from a phone elsewhere must not move them.
  const travel = await h.put('/api/vets/me/profile', { bio: 'Hello', time_zone: 'Europe/London' }, karachiVet);
  assert.equal(travel.status, 200, JSON.stringify(travel.body));
  assert.equal(h.fake.db.vet_profiles.find((p) => p.user_id === karachiVet.id).time_zone, null);
  const karachi = await startsOn(karachiVet, WINTER);
  assert.equal(karachi.timezone, 'Asia/Karachi');
  assert.deepEqual(karachi.slots.map((x) => x.start), [`${WINTER}T09:00:00+05:00`, `${WINTER}T10:00:00+05:00`]);

  // With no hours yet, the phone zone is the first guess.
  h.fake.db.vet_availability = h.fake.db.vet_availability.filter((x) => x.vet_id !== karachiVet.id);
  cache.clear();
  const first = await h.put('/api/vets/me/profile', { bio: 'Hello', time_zone: 'Asia/Dubai' }, karachiVet);
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.equal(h.fake.db.vet_profiles.find((p) => p.user_id === karachiVet.id).time_zone, 'Asia/Dubai');
  const mine = await h.get('/api/vets/me/profile', karachiVet);
  assert.equal(mine.body.profile.time_zone, 'Asia/Dubai');

  // A zone this server can't read is ignored; the profile still saves.
  const bad = await h.put('/api/vets/me/profile', { bio: 'x', time_zone: 'Nope/Nowhere' }, londonVet);
  assert.equal(bad.status, 200, JSON.stringify(bad.body));
  assert.equal(h.fake.db.vet_profiles.find((p) => p.user_id === londonVet.id).bio, 'x');
  assert.equal(h.fake.db.vet_profiles.find((p) => p.user_id === londonVet.id).time_zone, 'Europe/London');
});

test('phone numbers: US formats are accepted, everything accepted before still is', async () => {
  seed();
  for (const phone of ['(555) 123-4567', '555.123.4567', '+1 (555) 123-4567', '+92 300 1234567', '03001234567', '+44 (0)20 7946 0958']) {
    const r = await h.put('/api/vets/me/profile', { phone }, londonVet);
    assert.equal(r.status, 200, `${phone}: ${JSON.stringify(r.body)}`);
  }
  for (const phone of ['call me', '12', 'abc-123-4567']) {
    const r = await h.put('/api/vets/me/profile', { phone }, londonVet);
    assert.equal(r.status, 400, phone);
  }
});

test('the account Region (user_metadata) reaches req.user; headers are allowed by CORS', async () => {
  seed();
  const me = await h.get('/api/auth/me', travelling);
  assert.equal(me.status, 200, JSON.stringify(me.body));
  assert.deepEqual(me.body.user.region, { country: 'GB', currency: null, detected: 'PK', timeZone: 'Europe/London' });
  const plain = await h.get('/api/auth/me', owner);
  assert.equal(plain.body.user.region, null);

  const pre = await fetch(`${h.base}/api/vets`, {
    method: 'OPTIONS',
    headers: {
      Origin: 'http://localhost:8081',
      'Access-Control-Request-Method': 'GET',
      'Access-Control-Request-Headers': 'authorization,x-timezone,x-region-country,x-currency,x-currency-rate',
    },
  });
  const allowed = String(pre.headers.get('access-control-allow-headers') || '').toLowerCase();
  for (const name of ['x-timezone', 'x-region-country', 'x-currency', 'x-currency-rate']) {
    assert.ok(allowed.includes(name), `${name} in ${allowed}`);
  }
});
