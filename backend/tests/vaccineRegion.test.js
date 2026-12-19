// Vaccine schedules by country (rabies rules), the new vaccine name patterns,
// and the vaccination endpoints using the caller's own time zone and country.
// Pakistan and old app builds (no region headers) keep today's rules exactly.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const { startHarness } = require('./helpers/harness');
const V = require('../utils/vaccineSchedule');
const cache = require('../utils/cache');

const id = () => crypto.randomUUID();

// ─── name patterns ───────────────────────────────────────────────────────────

// The match lists as they were before the region work: every name below must
// still give exactly these keys.
const OLD_MATCH = {
  dog: {
    dhpp: [/dhpp/, /dapp/, /da2pp/, /dhlpp/, /distemper/, /parvo/, /[5-8]in1/],
    rabies: [/rabi/, /rabvac/, /imrab/, /defensor/],
    leptospirosis: [/lepto/, /dhlpp/, /dhppil/, /dhppl/, /dappl/, /[78]in1/],
    bordetella: [/bordet/, /kennelcough/],
  },
  cat: {
    fvrcp: [/fvrcp/, /fvrc/, /rcp/, /rhinotrach/, /calici/, /panleuk/, /tricat/, /[34]in1/],
    rabies: [/rabi/, /rabvac/, /imrab/, /defensor/],
    felv: [/felv/, /felineleuk/, /leukemia/, /leukaemia/],
  },
};
const oldKeys = (name, species) => {
  const n = String(name || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  if (!n) return [];
  return Object.entries(OLD_MATCH[species]).filter(([, res]) => res.some((re) => re.test(n))).map(([k]) => k);
};

const LEGACY_NAMES = {
  dog: ['DHPP', 'DAPP', 'DA2PP', 'DHLPP', 'DHPPiL', 'DHPPL', 'DAPPL', 'Distemper', 'Parvovirus', 'Canine 5 in 1',
    '6-in-1', '7 in 1', '8in1', 'Rabies', 'Anti-Rabies', 'Rabvac 3', 'Imrab', 'Defensor 3', 'Leptospirosis',
    'Lepto booster', 'Bordetella', 'Kennel Cough', 'Coronavirus', 'Giardia', 'Lyme', 'Deworming', ''],
  cat: ['FVRCP', 'FVRC', 'RCP', 'Rhinotracheitis', 'Calicivirus', 'Panleukopenia', 'Nobivac Tricat', '3 in 1',
    '4-in-1', 'Rabies', 'FeLV', 'Feline leukemia', 'Feline Leukaemia', 'Chlamydia', 'FIP', ''],
};

test('patterns: every legacy name matches exactly as before', () => {
  for (const species of ['dog', 'cat']) {
    for (const name of LEGACY_NAMES[species]) {
      assert.deepEqual(V.matchVaccineKeys(name, species), oldKeys(name, species), `${species} "${name}"`);
    }
  }
});

test('patterns: international vaccine names are recognised', () => {
  const dog = (n) => V.matchVaccineKeys(n, 'dog');
  const cat = (n) => V.matchVaccineKeys(n, 'cat');
  assert.deepEqual(dog('Nobivac DHP'), ['dhpp']);
  assert.deepEqual(dog('Nobivac DHPPi'), ['dhpp']);
  assert.deepEqual(dog('Nobivac L4'), ['leptospirosis']);
  assert.deepEqual(dog('Nobivac DHPPi + L4'), ['dhpp', 'leptospirosis']);
  assert.deepEqual(dog('C3'), ['dhpp']);
  assert.deepEqual(dog('C5'), ['dhpp', 'bordetella']);
  assert.deepEqual(dog('Protech C5'), ['dhpp', 'bordetella']);
  assert.deepEqual(dog('Vanguard Plus 5'), ['dhpp']);
  assert.deepEqual(dog('Canigen DHPPi'), ['dhpp']);
  assert.deepEqual(dog('Eurican DAP'), ['dhpp']);
  assert.deepEqual(dog('Duramune Max 5'), ['dhpp']);
  assert.deepEqual(dog('Nobivac KC'), ['bordetella']);
  assert.deepEqual(dog('Bronchi-Shield III'), ['bordetella']);
  assert.deepEqual(cat('F3'), ['fvrcp']);
  assert.deepEqual(cat('Feligen CRP'), ['fvrcp']);
  assert.deepEqual(cat('Felocell 3'), ['fvrcp']);
  assert.deepEqual(cat('Purevax RCP'), ['fvrcp']);
  // Brands ending in "vac" plus a number are not C3 / C5.
  assert.deepEqual(dog('Rabvac 3'), ['rabies']);
  assert.deepEqual(dog('Rabvac 5'), ['rabies']);
  // Species-less lookups still search both lists.
  assert.deepEqual(V.matchVaccineKeys('F3'), ['fvrcp']);
});

// ─── rabies rules by country ────────────────────────────────────────────────

const TODAY = '2026-06-15';
const puppy = { species: 'Dog', age_years: 1, created_at: '2026-06-01T00:00:00Z' };
const kitten = { species: 'Cat', age_years: 1, created_at: '2026-06-01T00:00:00Z' };
const rabiesOf = (s) => s.items.find((i) => i.vaccine_key === 'rabies');

test('schedule: no country and PK are exactly the Pakistan table', () => {
  const recs = [{ id: 'r1', vaccine_name: 'Rabies', administered_date: '2026-01-10' }];
  const base = V.computeSchedule(puppy, recs, { today: TODAY });
  assert.deepEqual(V.computeSchedule(puppy, recs, { today: TODAY, country: 'PK' }), base);
  assert.deepEqual(V.computeSchedule(puppy, recs, { today: TODAY, country: null }), base);
  assert.deepEqual(V.computeSchedule(puppy, recs, { today: TODAY, country: 'pk' }), base);
  const r = rabiesOf(base);
  assert.equal(r.core, true);
  assert.equal(r.description, 'First dose at 12–16 weeks, then every year.');
  assert.equal(r.next_due_date, '2027-01-10');
  // The shared table itself is never changed.
  assert.equal(V.VACCINE_SCHEDULES.dog.find((v) => v.key === 'rabies').core, true);
});

test('schedule: rabies is optional in rabies-free countries (GB)', () => {
  const s = V.computeSchedule(puppy, [], { today: TODAY, country: 'GB' });
  const r = rabiesOf(s);
  assert.equal(r.core, false);
  assert.equal(r.description, 'Not routinely needed where you live. Your pet needs it to travel abroad.');
  assert.equal(r.status, 'not_started');
  assert.equal(r.note, 'Optional vaccine. Ask your vet whether your pet needs it.');
  // Other vaccines are unchanged.
  const pk = V.computeSchedule(puppy, [], { today: TODAY });
  assert.deepEqual(s.items.filter((i) => i.vaccine_key !== 'rabies'), pk.items.filter((i) => i.vaccine_key !== 'rabies'));
  assert.equal(V.computeSchedule(kitten, [], { today: TODAY, country: 'AU' }).items.find((i) => i.vaccine_key === 'rabies').core, false);
});

test('schedule: JP keeps rabies core for dogs, optional for cats', () => {
  const dog = rabiesOf(V.computeSchedule(puppy, [], { today: TODAY, country: 'JP' }));
  assert.equal(dog.core, true);
  assert.equal(dog.description, V.RABIES_ELSEWHERE_DESCRIPTION);
  const cat = rabiesOf(V.computeSchedule(kitten, [], { today: TODAY, country: 'JP' }));
  assert.equal(cat.core, false);
  assert.equal(cat.description, V.RABIES_OPTIONAL_DESCRIPTION);
});

test('schedule: other countries keep rabies core, 1 to 3 year wording, same booster dates', () => {
  const recs = [{ id: 'r1', vaccine_name: 'Rabies', administered_date: '2026-01-10' }];
  const us = rabiesOf(V.computeSchedule(puppy, recs, { today: TODAY, country: 'US' }));
  assert.equal(us.core, true);
  assert.equal(us.description,
    'First dose at 12 to 16 weeks, then every 1 to 3 years depending on the vaccine and local rules. Follow your vet.');
  assert.equal(us.next_due_date, '2027-01-10');
  // A record's own next due date still wins.
  const own = rabiesOf(V.computeSchedule(puppy, [{ ...recs[0], next_due_date: '2029-01-10' }], { today: TODAY, country: 'US' }));
  assert.equal(own.next_due_date, '2029-01-10');
  assert.equal(own.next_due_source, 'record');
});

test('suggestNextDue: takes { today, country } and keeps the dates', () => {
  const a = V.suggestNextDue(puppy, [], 'Rabies', '2026-06-01', { today: TODAY });
  const b = V.suggestNextDue(puppy, [], 'Rabies', '2026-06-01', { today: TODAY, country: 'GB' });
  assert.deepEqual(a, b);
  assert.equal(a.vaccine_key, 'rabies');
  assert.deepEqual(V.suggestNextDue(puppy, [], 'Protech C5', '2026-06-01', { today: TODAY, country: 'AU' }).vaccine_key, 'dhpp');
});

// ─── HTTP: the caller's time zone and country ────────────────────────────────

let h;
test.before(async () => { h = await startHarness(); });
test.after(async () => { await h.close(); });

const seed = (extraUser = {}) => {
  const owner = { id: id(), email: `v${id().slice(0, 6)}@x.test`, name: 'Owner', role: 'user', ...extraUser };
  const pet = { id: id(), owner_id: owner.id, name: 'Bruno', species: 'Dog', breed: null, age_years: 1, created_at: new Date().toISOString() };
  h.fake.reset({ users: [owner], pets: [pet], vaccinations: [] });
  return { owner, pet };
};
const GB = { 'X-Timezone': 'Europe/London', 'X-Region-Country': 'GB' };

test('GET schedule: GB header makes rabies optional; no header keeps Pakistan rules', async () => {
  const { owner, pet } = seed();
  const pk = await h.get(`/api/vaccinations/${pet.id}/schedule`, owner);
  assert.equal(pk.status, 200, JSON.stringify(pk.body));
  assert.equal(pk.body.items.find((i) => i.vaccine_key === 'rabies').core, true);
  const gb = await h.get(`/api/vaccinations/${pet.id}/schedule`, owner, GB);
  assert.equal(gb.body.items.find((i) => i.vaccine_key === 'rabies').core, false);
});

test('GET schedule: the account country counts when the app sends no header', async () => {
  const { owner, pet } = seed({ user_metadata: { region: { country: 'NZ' } } });
  const res = await h.get(`/api/vaccinations/${pet.id}/schedule`, owner);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.items.find((i) => i.vaccine_key === 'rabies').core, false);
});

test('upcoming: per-country lists are cached apart and dropped together', async () => {
  const { owner, pet } = seed();
  const keyOf = (r) => r.body.vaccinations.map((v) => v.vaccine_key).sort().join(',');
  const pk = await h.get('/api/vaccinations/upcoming', owner);
  assert.equal(pk.status, 200, JSON.stringify(pk.body));
  assert.ok(keyOf(pk).includes('rabies'), keyOf(pk)); // core, never started
  const gb = await h.get('/api/vaccinations/upcoming', owner, GB);
  assert.ok(!keyOf(gb).includes('rabies'), keyOf(gb)); // optional in GB
  assert.ok(!gb.body.cached);
  assert.equal((await h.get('/api/vaccinations/upcoming', owner, GB)).body.cached, true);
  assert.equal((await h.get('/api/vaccinations/upcoming', owner)).body.cached, true);

  // Adding a record drops every variant.
  const add = await h.post('/api/vaccinations', { pet_id: pet.id, vaccine_name: 'Rabies', administered_date: '2026-01-10' }, owner);
  assert.equal(add.status, 201, JSON.stringify(add.body));
  assert.ok(!(await h.get('/api/vaccinations/upcoming', owner)).body.cached);
  assert.ok(!(await h.get('/api/vaccinations/upcoming', owner, GB)).body.cached);

  // Dropping just the base key (what petController does) makes every variant stale too.
  cache.invalidate(`vaccinations_upcoming_${owner.id}`);
  assert.ok(!(await h.get('/api/vaccinations/upcoming', owner, GB)).body.cached);
});

test('loadUpcomingVaccinations(userId, { today, country }) contract', async () => {
  const { owner } = seed();
  const { loadUpcomingVaccinations } = require('../controllers/vaccinationController');
  const pk = await loadUpcomingVaccinations(owner.id);
  const gb = await loadUpcomingVaccinations(owner.id, { today: pk.today, country: 'GB' });
  assert.equal(gb.today, pk.today);
  assert.ok(pk.vaccinations.some((v) => v.vaccine_key === 'rabies'));
  assert.ok(!gb.vaccinations.some((v) => v.vaccine_key === 'rabies'));
  const later = await loadUpcomingVaccinations(owner.id, { today: '2030-01-01' });
  assert.equal(later.today, '2030-01-01');
  assert.equal(later.cached, false);
});

test('administered date: "today" is the caller\'s own day (Pacific/Auckland ahead of Karachi)', async (t) => {
  // 14:00 UTC on 15 June: 19:00 in Karachi, already 02:00 on 16 June in Auckland.
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-06-15T14:00:00Z') });
  const { owner, pet } = seed();
  const body = { pet_id: pet.id, vaccine_name: 'DHPP', administered_date: '2026-06-16' };
  const old = await h.post('/api/vaccinations', body, owner);
  assert.equal(old.status, 400, JSON.stringify(old.body));
  assert.equal(old.body.message, 'Administered date cannot be in the future');
  const nz = await h.post('/api/vaccinations', body, owner, { 'X-Timezone': 'Pacific/Auckland' });
  assert.equal(nz.status, 201, JSON.stringify(nz.body));
  // Karachi's own today is still fine without a header.
  const pk = await h.post('/api/vaccinations', { ...body, administered_date: '2026-06-15' }, owner);
  assert.equal(pk.status, 201, JSON.stringify(pk.body));
});
