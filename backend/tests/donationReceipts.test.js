// Payments are simulated, so stored transaction IDs start with "TEST-". Only
// admins see that marker: donors and NGO staff get the ID without it, on every
// endpoint that returns a donation or a receipt.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const path = require('path');
const { startHarness } = require('./helpers/harness');

const id = () => crypto.randomUUID();
const donor = { id: id(), email: 'donor@x.test', name: 'Olivia', role: 'user' };
const ngo = { id: id(), email: 'ngo@x.test', name: 'Hope NGO', role: 'ngo' };
const admin = { id: id(), email: 'admin@x.test', name: 'Ali', role: 'admin' };
const users = [donor, ngo, admin];
const at = '2026-12-20T10:00:00.000Z';
const row = (over = {}) => ({
  id: id(), donor_id: donor.id, campaign_id: null, amount: 2500, currency: 'PKR', payment_method: 'card', card_last4: '4242',
  status: 'completed', is_anonymous: false, transaction_id: 'TEST-CARD-1424DF2266F5', receipt_number: 'DON-2026-B32AZR',
  created_at: at, completed_at: at, ...over,
});

let h;
let cache;
test.before(async () => {
  h = await startHarness();
  cache = require(path.join(__dirname, '..', 'utils', 'cache'));
});
test.after(async () => { await h.close(); });

const seed = (...donations) => { cache.clear(); h.fake.reset({ users, fundraising_campaigns: [], donations }); };
const hasMarker = (body) => /TEST-/.test(JSON.stringify(body));

test('publicTransactionId: only admins get the marker; other IDs and empty values are untouched', () => {
  const { publicTransactionId } = require('../controllers/donationController')._internal;
  assert.equal(publicTransactionId('TEST-CARD-1A', 'admin'), 'TEST-CARD-1A');
  for (const role of ['user', 'ngo', 'vet', undefined]) assert.equal(publicTransactionId('TEST-CARD-1A', role), 'CARD-1A');
  assert.equal(publicTransactionId('CARD-TEST-1', 'user'), 'CARD-TEST-1');
  assert.equal(publicTransactionId(null, 'user'), null);
  assert.equal(publicTransactionId(undefined, 'user'), undefined);
});

test('a new donation: the donor never sees the marker, the database keeps it', async () => {
  for (const [method, details] of [
    ['card', { card_number: '4242424242424242', expiry: '12/40', cvv: '123', card_name: 'Olivia' }],
    ['jazzcash', { mobile: '03001234567' }],
    ['easypaisa', { mobile: '03001234567' }],
  ]) {
    seed();
    const r = await h.post('/api/donations', { amount: 500, payment_method: method, payment_details: details }, donor);
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.match(r.body.receipt.transaction_id, new RegExp(`^${method.toUpperCase()}-[0-9A-F]{12}$`));
    assert.equal(r.body.donation.transaction_id, r.body.receipt.transaction_id);
    assert.equal(hasMarker(r.body), false);
    assert.equal(r.body.receipt.test_mode, true, 'still flagged for the admin-only note');
    assert.equal(h.fake.db.donations[0].transaction_id, `TEST-${r.body.receipt.transaction_id}`);
  }
});

test('a declined donation hides it too', async () => {
  seed();
  const r = await h.post('/api/donations', { amount: 500, payment_method: 'easypaisa', payment_details: { mobile: '03001230000' } }, donor);
  assert.equal(r.status, 402);
  assert.match(r.body.donation.transaction_id, /^EASYPAISA-/);
  assert.equal(hasMarker(r.body), false);
});

test('history, receipt, staff list and stats: marker for admins only', async () => {
  const d = row();
  seed(d);
  const mine = await h.get('/api/donations/mine', donor);
  assert.equal(mine.body.donations[0].transaction_id, 'CARD-1424DF2266F5');

  const urls = [`/api/donations/${d.id}/receipt`, '/api/donations', '/api/donations/stats'];
  for (const [user, id_] of [[ngo, 'CARD-1424DF2266F5'], [admin, 'TEST-CARD-1424DF2266F5']]) {
    const [receipt, list, stats] = await Promise.all(urls.map((u) => h.get(u, user)));
    assert.equal(receipt.body.receipt.transaction_id, id_);
    assert.equal(receipt.body.donation.transaction_id, id_);
    assert.equal(receipt.body.receipt.test_mode, true);
    assert.equal(list.body.donations[0].transaction_id, id_);
    assert.equal(stats.body.stats.recent[0].transaction_id, id_);
  }
  const own = await h.get(`/api/donations/${d.id}/receipt`, donor);
  assert.equal(own.body.receipt.transaction_id, 'CARD-1424DF2266F5');
  assert.equal(hasMarker(own.body), false);
});

test('staff can search by the ID printed on a receipt, with or without the marker', async () => {
  const a = row();
  const b = row({ transaction_id: 'TEST-JAZZCASH-AAAA00000001', payment_method: 'jazzcash', receipt_number: 'DON-2026-AAAAAA' });
  const live = row({ transaction_id: 'CARD-99FF', receipt_number: 'DON-2026-LLLLLL' });
  seed(a, b, live);
  const found = async (q, user = admin) => {
    const r = await h.get(`/api/donations?search=${encodeURIComponent(q)}`, user);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return r.body.donations.map((x) => x.id).sort();
  };
  assert.deepEqual(await found('CARD-1424DF2266F5'), [a.id]);
  assert.deepEqual(await found('card-1424', ngo), [a.id]);
  assert.deepEqual(await found('TEST-CARD-1424DF2266F5'), [a.id]);
  assert.deepEqual(await found('JAZZCASH-AAAA'), [b.id]);
  assert.deepEqual(await found('CARD-'), [a.id, live.id].sort());
  assert.deepEqual(await found('CARD-1),amount.gt.(0'), []);
  assert.deepEqual(await found('DON-2026-AAAAAA'), [b.id]);
  // A name or email that only starts like an ID is still a donor search.
  h.fake.db.users.find((u) => u.id === donor.id).name = 'Card-Hopkins';
  assert.equal((await found('Card-Hopkins')).length, 3);
});
