// DELETE /api/adoptions/:id: a listing with pending applications can't be
// deleted by its poster until those are decided.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const path = require('path');
const { startHarness } = require('./helpers/harness');

const id = () => crypto.randomUUID();

const poster = { id: id(), email: 'poster@x.test', name: 'Paula', role: 'user' };
const applicant = { id: id(), email: 'app@x.test', name: 'Adam', role: 'user' };
const applicant2 = { id: id(), email: 'app2@x.test', name: 'Aisha', role: 'user' };
const stranger = { id: id(), email: 'str@x.test', name: 'Sam', role: 'user' };
const admin = { id: id(), email: 'admin@x.test', name: 'Admin', role: 'admin' };
const users = [poster, applicant, applicant2, stranger, admin];

let h;
let cache;

test.before(async () => {
  h = await startHarness();
  cache = require(path.join(__dirname, '..', 'utils', 'cache'));
});
test.after(async () => { await h.close(); });

const seed = (statuses = []) => {
  cache.clear();
  const listing = {
    id: id(), posted_by: poster.id, pet_name: 'Bella', species: 'dog', images: [], status: 'available',
  };
  const requesters = [applicant, applicant2];
  const requests = statuses.map((status, i) => ({
    id: id(), listing_id: listing.id, requester_id: requesters[i % 2].id, status, message: 'Hi',
  }));
  h.fake.reset({ users, adoption_listings: [listing], adoption_requests: requests });
  return listing;
};
const exists = (listing) => h.fake.db.adoption_listings.some((l) => l.id === listing.id);

test('the poster cannot delete a listing with a pending application', async () => {
  const listing = seed(['pending']);
  const r = await h.send('DELETE', `/api/adoptions/${listing.id}`, undefined, poster);
  assert.equal(r.status, 409, JSON.stringify(r.body));
  assert.equal(r.body.code, 'pending_applications');
  assert.equal(r.body.pending_count, 1);
  assert.equal(r.body.message, 'This listing has 1 pending application. Approve or decline it first.');
  assert.ok(exists(listing));
});

test('the message counts every pending application', async () => {
  const listing = seed(['pending', 'pending', 'rejected']);
  const r = await h.send('DELETE', `/api/adoptions/${listing.id}`, undefined, poster);
  assert.equal(r.status, 409, JSON.stringify(r.body));
  assert.equal(r.body.pending_count, 2);
  assert.equal(r.body.message, 'This listing has 2 pending applications. Approve or decline them first.');
  assert.ok(exists(listing));
});

test('a listing with no applications deletes as before', async () => {
  const listing = seed([]);
  const r = await h.send('DELETE', `/api/adoptions/${listing.id}`, undefined, poster);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.ok(!exists(listing));
});

test('a listing with only decided applications deletes', async () => {
  const listing = seed(['rejected', 'withdrawn']);
  const r = await h.send('DELETE', `/api/adoptions/${listing.id}`, undefined, poster);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.ok(!exists(listing));
});

test('someone else still gets "not found" and nothing is deleted', async () => {
  const listing = seed(['pending']);
  const r = await h.send('DELETE', `/api/adoptions/${listing.id}`, undefined, stranger);
  assert.equal(r.status, 404, JSON.stringify(r.body));
  assert.ok(exists(listing));
  const r2 = await h.send('DELETE', `/api/adoptions/${seed([]).id}`, undefined, stranger);
  assert.equal(r2.status, 404, JSON.stringify(r2.body));
});

test('an admin moderating someone else\'s listing can still remove it', async () => {
  const listing = seed(['pending']);
  const r = await h.send('DELETE', `/api/adoptions/${listing.id}`, undefined, admin);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.ok(!exists(listing));
});
