const supabase = require('../config/supabase');
const { uploadFile, deleteFile } = require('../utils/storageUpload');
const { storagePathFromUrl } = require('../utils/storagePath');
const { badRequest: bad, fail, handleError } = require('../utils/http');
const { isUuid, clampInt } = require('../utils/validation');
const cache = require('../utils/cache');
const { TTL, keys, invalidateAdoptionListings } = require('../utils/cacheKeys');

// ─────────────────────────────────────────────────────────────────────────────
// Module 11 - Pet Adoption Platform
//   • post pets for adoption (with up to 5 photos)
//   • browse / view a pet's profile (age, breed, health)
//   • submit and withdraw adoption applications
//   • poster/admin review: approve (marks adopted, auto-rejects others) / reject
// The backend uses the service key (RLS bypassed), so every ownership check is here.
// ─────────────────────────────────────────────────────────────────────────────

const POST_ROLES = ['user', 'ngo', 'admin'];
const APPLY_ROLES = ['user', 'ngo', 'admin'];
const GENDERS = ['male', 'female', 'unknown'];
const SIZES = ['small', 'medium', 'large'];
const HOME_TYPES = ['house', 'apartment', 'farm', 'other'];
const ACTIVE_REQUEST = ['pending', 'approved'];
const REQUEST_STATUSES = ['pending', 'approved', 'rejected', 'withdrawn'];
const MAX_IMAGES = 5;
const MAX_AGE = 40;
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 50;
const MAX_OFFSET = 10000;
const MAX_OWN_ROWS = 500; // cap for "my listings / my applications / applications for a listing"

const LIMITS = {
  pet_name: 100, species: 100, breed: 100, color: 100, location: 255, contact_phone: 50,
  description: 2000, health_notes: 1000,
  message: 1000, phone: 50, address: 500, experience: 1000, decision_note: 500,
};

const AUTO_REJECT_NOTE = 'Another applicant was approved for this pet.';

// Joins to users must be aliased: adoption_listings has two FKs to users
// (posted_by, adopted_by), and an unaliased embed is ambiguous.
const POSTER = 'poster:users!posted_by(id, name, role, email, avatar_url)';
const LISTING_SELECT = `*, ${POSTER}`;
const REQUEST_SELECT = '*, requester:users!requester_id(id, name, email, avatar_url)';
const MY_REQUEST_SELECT =
  '*, listing:adoption_listings(id, pet_name, species, breed, age_years, gender, images, status, ' +
  `location, contact_phone, posted_by, adopted_by, ${POSTER})`;

const PHONE_RE = /^[0-9+\-\s().]{6,25}$/;

const handle = (res, err) => handleError(res, err, 'adoption');

const nowIso = () => new Date().toISOString();
const isAdmin = (user) => user.role === 'admin';
const isPoster = (listing, user) => listing.posted_by === user.id;

// ── Field parsing ────────────────────────────────────────────────────────────

const has = (body, key) => body[key] !== undefined;

// Trim + cap a text field. Returns null for empty.
const text = (body, key) => {
  const v = body[key];
  if (v === undefined || v === null) return null;
  const s = String(v).trim();
  if (!s) return null;
  if (s.length > LIMITS[key]) throw bad(`${key.replace(/_/g, ' ')} must be at most ${LIMITS[key]} characters`);
  return s;
};

// FormData sends booleans as strings.
const bool = (body, key) => {
  const v = body[key];
  if (v === undefined || v === null || v === '') return undefined;
  if (v === true || v === false) return v;
  const s = String(v).trim().toLowerCase();
  if (['true', '1', 'yes', 'on'].includes(s)) return true;
  if (['false', '0', 'no', 'off'].includes(s)) return false;
  throw bad(`${key.replace(/_/g, ' ')} must be true or false`);
};

const enumOf = (body, key, allowed) => {
  const v = body[key];
  if (v === undefined || v === null || String(v).trim() === '') return null;
  const s = String(v).trim().toLowerCase();
  if (!allowed.includes(s)) throw bad(`${key.replace(/_/g, ' ')} must be one of: ${allowed.join(', ')}`);
  return s;
};

const age = (body) => {
  const v = body.age_years;
  if (v === undefined || v === null || String(v).trim() === '') return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0 || n > MAX_AGE) throw bad(`Age must be a number between 0 and ${MAX_AGE} years`);
  return Math.round(n * 10) / 10;
};

const phone = (body, key) => {
  const s = text(body, key);
  if (s && !PHONE_RE.test(s)) throw bad('Please enter a valid phone number');
  return s;
};

// Every listing field a client may set, validated. Only keys present in the
// body are returned (so PATCH leaves the rest untouched).
const LISTING_FIELDS = {
  pet_name: (b) => text(b, 'pet_name'),
  species: (b) => text(b, 'species'),
  breed: (b) => text(b, 'breed'),
  age_years: (b) => age(b),
  gender: (b) => enumOf(b, 'gender', GENDERS),
  size: (b) => enumOf(b, 'size', SIZES),
  color: (b) => text(b, 'color'),
  description: (b) => text(b, 'description'),
  health_notes: (b) => text(b, 'health_notes'),
  location: (b) => text(b, 'location'),
  contact_phone: (b) => phone(b, 'contact_phone'),
  is_vaccinated: (b) => bool(b, 'is_vaccinated'),
  is_neutered: (b) => bool(b, 'is_neutered'),
};

const parseListingFields = (body) => {
  const out = {};
  for (const [key, parse] of Object.entries(LISTING_FIELDS)) {
    if (!has(body, key)) continue;
    const v = parse(body);
    if (v !== undefined) out[key] = v;
  }
  return out;
};

const parseApplication = (body) => {
  const message = text(body, 'message');
  if (!message) throw bad('Please write a short message to the poster');
  return {
    message,
    phone: phone(body, 'phone'),
    address: text(body, 'address'),
    home_type: enumOf(body, 'home_type', HOME_TYPES),
    has_other_pets: bool(body, 'has_other_pets') ?? false,
    has_children: bool(body, 'has_children') ?? false,
    experience: text(body, 'experience'),
  };
};

// `remove_images` may arrive as a JSON array string, a repeated field or one URL.
const parseUrlList = (v) => {
  if (v === undefined || v === null || v === '') return [];
  if (Array.isArray(v)) return v.map(String);
  const s = String(v).trim();
  if (s.startsWith('[')) {
    try {
      const arr = JSON.parse(s);
      if (Array.isArray(arr)) return arr.map(String);
    } catch { /* fall through */ }
    throw bad('remove_images must be a list of image URLs');
  }
  return [s];
};

// ── Storage helpers ──────────────────────────────────────────────────────────

const checkImageFiles = (files) => {
  for (const f of files) {
    if (!String(f.mimetype || '').startsWith('image/')) throw bad('Only image files can be attached to a listing');
  }
};

const uploadImages = async (files) => {
  const urls = [];
  try {
    for (const file of files) {
      const result = await uploadFile(file.buffer, 'adoptions', file.mimetype);
      urls.push(result.secure_url);
    }
  } catch (err) {
    removeStoredImages(urls);
    throw err;
  }
  return urls;
};

// Path inside our bucket, only for files this module uploaded (adoptions/…).
// Images copied from a pet profile (avatars) are never deleted from here.
const adoptionPathFromUrl = (url) => storagePathFromUrl(url, { prefix: 'adoptions/' });

// Fire-and-forget cleanup; a leftover file is not worth failing the request.
const removeStoredImages = (urls) => {
  for (const url of urls || []) {
    const path = adoptionPathFromUrl(url);
    if (path) deleteFile(path).catch((e) => console.warn('Adoption image cleanup failed:', e.message));
  }
};

// ── Loaders / shaping ────────────────────────────────────────────────────────

const loadListing = async (id, select = '*') => {
  if (!isUuid(id)) return null;
  const { data, error } = await supabase.from('adoption_listings').select(select).eq('id', id).maybeSingle();
  if (error) throw error;
  return data;
};

const loadRequest = async (id) => {
  if (!isUuid(id)) return null;
  const { data, error } = await supabase.from('adoption_requests').select('*').eq('id', id).maybeSingle();
  if (error) throw error;
  return data;
};

const emptyCounts = () => ({ total: 0, pending: 0, approved: 0, rejected: 0, withdrawn: 0 });

// { listing_id: {total, pending, approved, rejected, withdrawn} }
const countRequests = async (listingIds) => {
  const counts = {};
  if (!listingIds.length) return counts;
  const { data, error } = await supabase
    .from('adoption_requests').select('listing_id, status').in('listing_id', listingIds);
  if (error) throw error;
  for (const r of data || []) {
    const c = (counts[r.listing_id] ||= emptyCounts());
    c.total += 1;
    if (c[r.status] !== undefined) c[r.status] += 1;
  }
  return counts;
};

// Contact details are shared with the poster, admins and the approved adopter only.
const shapeListing = (listing, { showContact }) => {
  if (!listing) return listing;
  const out = { ...listing, images: listing.images || [] };
  if (!showContact) {
    out.contact_phone = null;
    if (out.poster) out.poster = { ...out.poster, email: null };
  }
  return out;
};

// Strip PostgREST filter syntax from free-text search input.
const sanitizeSearch = (q) => String(q || '').replace(/[%_,()*\\:."']/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 100);

// ── POST /api/adoptions ──────────────────────────────────────────────────────
const createListing = async (req, res) => {
  let uploaded = [];
  try {
    if (!POST_ROLES.includes(req.user.role)) return fail(res, 403, 'Your role cannot post pets for adoption');
    const body = req.body || {};
    const files = req.files || [];
    checkImageFiles(files);

    const fields = parseListingFields(body);

    // Optional prefill from one of the caller's own pets; typed fields win.
    let petImages = [];
    if (body.pet_id) {
      if (!isUuid(String(body.pet_id))) return fail(res, 404, 'Pet not found');
      const { data: pet, error } = await supabase
        .from('pets').select('id, owner_id, name, species, breed, age_years, gender, color, avatar_url')
        .eq('id', body.pet_id).maybeSingle();
      if (error) throw error;
      if (!pet || (pet.owner_id !== req.user.id && !isAdmin(req.user))) return fail(res, 404, 'Pet not found');
      const g = String(pet.gender || '').toLowerCase();
      const fromPet = {
        pet_name: pet.name ? String(pet.name).slice(0, LIMITS.pet_name) : null,
        species: pet.species ? String(pet.species).slice(0, LIMITS.species) : null,
        breed: pet.breed ? String(pet.breed).slice(0, LIMITS.breed) : null,
        age_years: pet.age_years ?? null,
        gender: GENDERS.includes(g) ? g : null,
        color: pet.color ? String(pet.color).slice(0, LIMITS.color) : null,
      };
      for (const [k, v] of Object.entries(fromPet)) {
        if ((fields[k] === undefined || fields[k] === null) && v !== null) fields[k] = v;
      }
      if (pet.avatar_url) petImages = [pet.avatar_url];
    }

    if (!fields.pet_name) return fail(res, 400, "Pet name is required");
    if (!fields.species) return fail(res, 400, 'Species is required');

    uploaded = await uploadImages(files);
    const images = uploaded.length ? uploaded : petImages;

    const { data, error } = await supabase
      .from('adoption_listings')
      .insert({ ...fields, images, posted_by: req.user.id, status: 'available' })
      .select(LISTING_SELECT).single();
    if (error) throw error;
    invalidateAdoptionListings();

    res.status(201).json({ success: true, listing: shapeListing(data, { showContact: true }) });
  } catch (err) {
    removeStoredImages(uploaded);
    handle(res, err);
  }
};

// ── GET /api/adoptions ───────────────────────────────────────────────────────
// ?species=&size=&gender=&q=&sort=newest|oldest&limit=&offset=
const getListings = async (req, res) => {
  try {
    const qs = req.query || {};
    const limit = clampInt(qs.limit, { min: 1, max: MAX_LIMIT, fallback: DEFAULT_LIMIT });
    const offset = clampInt(qs.offset, { min: 0, max: MAX_OFFSET, fallback: 0 });

    // Normalised filters: validated here, and used as the cache key.
    const filters = { limit, offset, sort: qs.sort === 'oldest' ? 'oldest' : 'newest' };
    if (qs.species && String(qs.species).toLowerCase() !== 'all') {
      const species = sanitizeSearch(qs.species);
      if (species) filters.species = species.toLowerCase();
    }
    if (qs.size && qs.size !== 'all') {
      const size = String(qs.size).toLowerCase();
      if (!SIZES.includes(size)) return fail(res, 400, `size must be one of: ${SIZES.join(', ')}`);
      filters.size = size;
    }
    if (qs.gender && qs.gender !== 'all') {
      const gender = String(qs.gender).toLowerCase();
      if (!GENDERS.includes(gender)) return fail(res, 400, `gender must be one of: ${GENDERS.join(', ')}`);
      filters.gender = gender;
    }
    const q = sanitizeSearch(qs.q);
    if (q) filters.q = q.toLowerCase();

    // The raw page is the same for everyone (cached briefly, dropped on every
    // listing write); contact details are then hidden per viewer below.
    const page = await cache.getOrLoad(keys.adoptionList(filters), TTL.ADOPTION_LIST, async () => {
      let query = supabase
        .from('adoption_listings')
        .select(LISTING_SELECT, { count: 'exact' })
        .eq('status', 'available');
      if (filters.species) query = query.ilike('species', filters.species);
      if (filters.size) query = query.eq('size', filters.size);
      if (filters.gender) query = query.eq('gender', filters.gender);
      if (filters.q) {
        const p = `%${filters.q}%`;
        query = query.or(`pet_name.ilike.${p},breed.ilike.${p},species.ilike.${p},location.ilike.${p},description.ilike.${p}`);
      }
      const { data, error, count } = await query
        .order('created_at', { ascending: filters.sort === 'oldest' })
        .range(offset, offset + limit - 1);
      // Offset past the last row: an empty page, not an error.
      if (error?.code === 'PGRST103') return { rows: [], count: count ?? 0 };
      if (error) throw error;
      return { rows: data || [], count: count ?? (data || []).length };
    });

    const listings = page.rows.map((l) => shapeListing(l, { showContact: isPoster(l, req.user) || isAdmin(req.user) }));
    const total = page.count;
    res.json({ success: true, listings, total, limit, offset, has_more: offset + listings.length < total });
  } catch (err) {
    handle(res, err);
  }
};

// ── GET /api/adoptions/mine ──────────────────────────────────────────────────
const getMyListings = async (req, res) => {
  try {
    const { data, error } = await supabase
      .from('adoption_listings').select('*')
      .eq('posted_by', req.user.id)
      .order('created_at', { ascending: false })
      .limit(MAX_OWN_ROWS);
    if (error) throw error;

    const counts = await countRequests((data || []).map((l) => l.id));
    const listings = (data || []).map((l) => ({
      ...l,
      images: l.images || [],
      request_counts: counts[l.id] || emptyCounts(),
    }));
    res.json({ success: true, listings });
  } catch (err) {
    handle(res, err);
  }
};

// ── GET /api/adoptions/:id ───────────────────────────────────────────────────
const getListing = async (req, res) => {
  try {
    if (!isUuid(req.params.id)) return fail(res, 404, 'Listing not found');
    // The listing and the caller's latest application for it are independent reads.
    const [listing, { data: mine, error: mineErr }] = await Promise.all([
      loadListing(req.params.id, LISTING_SELECT),
      supabase
        .from('adoption_requests')
        .select('id, status, message, decision_note, created_at, updated_at')
        .eq('listing_id', req.params.id)
        .eq('requester_id', req.user.id)
        .order('created_at', { ascending: false })
        .limit(1),
    ]);
    if (!listing) return fail(res, 404, 'Listing not found');
    if (mineErr) throw mineErr;

    const manage = isPoster(listing, req.user) || isAdmin(req.user);
    const myRequest = mine?.[0] || null;

    // Adopted/pending listings stay visible to the people involved only.
    const involved = manage || !!myRequest || listing.adopted_by === req.user.id;
    if (listing.status !== 'available' && !involved) return fail(res, 404, 'Listing not found');

    const showContact = manage || myRequest?.status === 'approved';
    const out = shapeListing(listing, { showContact });
    out.my_request = myRequest;
    out.is_mine = isPoster(listing, req.user);
    out.can_manage = manage;
    out.can_apply = listing.status === 'available' && !isPoster(listing, req.user)
      && APPLY_ROLES.includes(req.user.role)
      && !(myRequest && ACTIVE_REQUEST.includes(myRequest.status));
    if (manage) {
      const counts = await countRequests([listing.id]);
      out.request_counts = counts[listing.id] || emptyCounts();
      out.request_count = out.request_counts.total;
    }
    res.json({ success: true, listing: out });
  } catch (err) {
    handle(res, err);
  }
};

// ── PATCH /api/adoptions/:id ─────────────────────────────────────────────────
// Multipart or JSON. Editable fields + optional status ('available'|'pending'),
// new `images` files, and `remove_images` (URLs to drop).
const updateListing = async (req, res) => {
  let uploaded = [];
  try {
    const listing = await loadListing(req.params.id);
    if (!listing || (!isPoster(listing, req.user) && !isAdmin(req.user))) return fail(res, 404, 'Listing not found');
    if (listing.status === 'adopted') return fail(res, 409, 'This pet has already been adopted; the listing can no longer be edited');

    const body = req.body || {};
    const files = req.files || [];
    checkImageFiles(files);

    const updates = parseListingFields(body);
    if (has(body, 'pet_name') && !updates.pet_name) return fail(res, 400, 'Pet name is required');
    if (has(body, 'species') && !updates.species) return fail(res, 400, 'Species is required');

    if (has(body, 'status')) {
      const status = String(body.status).trim().toLowerCase();
      if (status === 'adopted') return fail(res, 400, 'Approve an application to mark the pet as adopted');
      if (!['available', 'pending'].includes(status)) return fail(res, 400, 'status must be available or pending');
      updates.status = status;
    }

    const current = listing.images || [];
    const toRemove = parseUrlList(body.remove_images).filter((u) => current.includes(u));
    const kept = current.filter((u) => !toRemove.includes(u));
    if (kept.length + files.length > MAX_IMAGES) {
      return fail(res, 400, `A listing can have at most ${MAX_IMAGES} photos`);
    }
    if (files.length || toRemove.length) {
      uploaded = await uploadImages(files);
      updates.images = [...kept, ...uploaded];
    }

    if (!Object.keys(updates).length) return fail(res, 400, 'Nothing to update');
    updates.updated_at = nowIso();

    const { data, error } = await supabase
      .from('adoption_listings').update(updates)
      .eq('id', listing.id).neq('status', 'adopted')
      .select(LISTING_SELECT).maybeSingle();
    if (error) throw error;
    if (!data) {
      removeStoredImages(uploaded);
      return fail(res, 409, 'This pet has already been adopted; the listing can no longer be edited');
    }
    invalidateAdoptionListings();

    removeStoredImages(toRemove);
    res.json({ success: true, listing: shapeListing(data, { showContact: true }) });
  } catch (err) {
    removeStoredImages(uploaded);
    handle(res, err);
  }
};

// ── DELETE /api/adoptions/:id ────────────────────────────────────────────────
// Adopted listings are kept as the adoption record (admins may still delete).
const deleteListing = async (req, res) => {
  try {
    const listing = await loadListing(req.params.id);
    if (!listing || (!isPoster(listing, req.user) && !isAdmin(req.user))) return fail(res, 404, 'Listing not found');
    if (listing.status === 'adopted' && !isAdmin(req.user)) {
      return fail(res, 409, 'Adopted listings are kept as the adoption record and cannot be deleted');
    }
    // The poster decides open applications first, so no applicant is left
    // waiting on a listing that vanished. Admins moderating someone else's
    // listing may still remove it.
    if (isPoster(listing, req.user)) {
      const { count, error: countErr } = await supabase
        .from('adoption_requests').select('id', { count: 'exact', head: true })
        .eq('listing_id', listing.id).eq('status', 'pending');
      if (countErr) throw countErr;
      if (count > 0) {
        const message = count === 1
          ? 'This listing has 1 pending application. Approve or decline it first.'
          : `This listing has ${count} pending applications. Approve or decline them first.`;
        return fail(res, 409, message, {
          code: 'pending_applications',
          pending_count: count,
        });
      }
    }

    const { error } = await supabase.from('adoption_listings').delete().eq('id', listing.id);
    if (error) throw error;
    invalidateAdoptionListings();
    removeStoredImages(listing.images);
    res.json({ success: true, message: 'Listing removed' });
  } catch (err) {
    handle(res, err);
  }
};

// ── Applications ─────────────────────────────────────────────────────────────

const createApplication = async (req, res, listingId) => {
  try {
    if (!APPLY_ROLES.includes(req.user.role)) return fail(res, 403, 'Your role cannot apply for adoption');
    const listing = await loadListing(listingId);
    if (!listing) return fail(res, 404, 'Listing not found');
    if (isPoster(listing, req.user)) return fail(res, 400, "You can't apply to adopt your own listing");
    if (listing.status !== 'available') return fail(res, 409, 'This pet is no longer accepting applications');

    const application = parseApplication(req.body || {});

    // Friendly pre-check; the partial unique index is the real guard (23505 below).
    const { data: existing, error: exErr } = await supabase
      .from('adoption_requests').select('id')
      .eq('listing_id', listing.id).eq('requester_id', req.user.id)
      .in('status', ACTIVE_REQUEST).limit(1);
    if (exErr) throw exErr;
    if (existing?.length) return fail(res, 409, 'You already applied to adopt this pet');

    const { data, error } = await supabase
      .from('adoption_requests')
      .insert({ ...application, listing_id: listing.id, requester_id: req.user.id, status: 'pending' })
      .select('*').single();
    if (error) {
      if (error.code === '23505') return fail(res, 409, 'You already applied to adopt this pet');
      throw error;
    }

    // Race: another application was approved between the status check above and
    // this insert. Approval auto-rejects only the requests pending at that
    // moment, so this one would otherwise stay "pending" on an adopted pet.
    const { data: current, error: reErr } = await supabase
      .from('adoption_listings').select('status').eq('id', listing.id).maybeSingle();
    if (reErr) throw reErr;
    if (!current || current.status === 'adopted') {
      const { error: rejErr } = await supabase
        .from('adoption_requests')
        .update({ status: 'rejected', decision_note: AUTO_REJECT_NOTE, updated_at: nowIso() })
        .eq('id', data.id).eq('status', 'pending');
      if (rejErr) console.error('adoption: rejecting late application failed:', rejErr.message);
      return fail(res, 409, 'This pet is no longer accepting applications');
    }
    res.status(201).json({ success: true, request: data });
  } catch (err) {
    handle(res, err);
  }
};

// POST /api/adoptions/:id/apply
const applyToListing = (req, res) => createApplication(req, res, req.params.id);

// POST /api/adoptions/request  { listing_id, message, ... }  (legacy path)
const submitRequest = (req, res) => createApplication(req, res, req.body?.listing_id);

// ── GET /api/adoptions/requests/mine ─────────────────────────────────────────
const getMyRequests = async (req, res) => {
  try {
    const { data, error } = await supabase
      .from('adoption_requests').select(MY_REQUEST_SELECT)
      .eq('requester_id', req.user.id)
      .order('created_at', { ascending: false })
      .limit(MAX_OWN_ROWS);
    if (error) throw error;
    const requests = (data || []).map((r) => ({
      ...r,
      listing: shapeListing(r.listing, { showContact: r.status === 'approved' }),
    }));
    res.json({ success: true, requests });
  } catch (err) {
    handle(res, err);
  }
};

// ── POST /api/adoptions/request/:id/withdraw ─────────────────────────────────
const withdrawRequest = async (req, res) => {
  try {
    const request = await loadRequest(req.params.id);
    if (!request || request.requester_id !== req.user.id) return fail(res, 404, 'Application not found');
    if (request.status !== 'pending') return fail(res, 409, `This application is already ${request.status}`);

    const { data, error } = await supabase
      .from('adoption_requests')
      .update({ status: 'withdrawn', updated_at: nowIso() })
      .eq('id', request.id).eq('status', 'pending')
      .select('*').maybeSingle();
    if (error) throw error;
    if (!data) return fail(res, 409, 'This application was already decided');
    res.json({ success: true, request: data });
  } catch (err) {
    handle(res, err);
  }
};

// ── GET /api/adoptions/:id/requests (poster/admin) ───────────────────────────
const getRequests = async (req, res) => {
  try {
    const listing = await loadListing(req.params.id || req.params.listing_id);
    if (!listing || (!isPoster(listing, req.user) && !isAdmin(req.user))) return fail(res, 404, 'Listing not found');

    let query = supabase.from('adoption_requests').select(REQUEST_SELECT).eq('listing_id', listing.id);
    const status = req.query?.status;
    if (status && status !== 'all') {
      if (!REQUEST_STATUSES.includes(status)) return fail(res, 400, `status must be one of: all, ${REQUEST_STATUSES.join(', ')}`);
      query = query.eq('status', status);
    }
    const { data, error } = await query.order('created_at', { ascending: false }).limit(MAX_OWN_ROWS);
    if (error) throw error;
    res.json({ success: true, listing: shapeListing(listing, { showContact: true }), requests: data || [] });
  } catch (err) {
    handle(res, err);
  }
};

// ── PATCH /api/adoptions/request/:id  { status: approved|rejected, decision_note } ──
const updateRequestStatus = async (req, res) => {
  try {
    const body = req.body || {};
    const status = String(body.status || '').trim().toLowerCase();
    if (!['approved', 'rejected'].includes(status)) return fail(res, 400, 'status must be approved or rejected');
    const decision_note = text(body, 'decision_note');

    const request = await loadRequest(req.params.id);
    const listing = request ? await loadListing(request.listing_id) : null;
    if (!request || !listing || (!isPoster(listing, req.user) && !isAdmin(req.user))) {
      return fail(res, 404, 'Application not found');
    }
    if (request.status !== 'pending') return fail(res, 409, `This application is already ${request.status}`);

    if (status === 'rejected') {
      const { data, error } = await supabase
        .from('adoption_requests')
        .update({ status: 'rejected', decision_note, updated_at: nowIso() })
        .eq('id', request.id).eq('status', 'pending')
        .select('*').maybeSingle();
      if (error) throw error;
      if (!data) return fail(res, 409, 'This application was already decided or withdrawn');
      return res.json({ success: true, request: data, listing, auto_rejected: 0 });
    }

    // Approve. Claim the listing first (conditional update = no double adoption).
    if (listing.status === 'adopted') return fail(res, 409, 'This pet has already been adopted');
    const ts = nowIso();
    const { data: adoptedListing, error: lErr } = await supabase
      .from('adoption_listings')
      .update({ status: 'adopted', adopted_by: request.requester_id, updated_at: ts })
      .eq('id', listing.id).in('status', ['available', 'pending'])
      .select('*').maybeSingle();
    if (lErr) throw lErr;
    if (!adoptedListing) return fail(res, 409, 'This pet has already been adopted');
    // No longer 'available': drop it from the public pages (also on revert below).
    invalidateAdoptionListings();

    const { data: approved, error: aErr } = await supabase
      .from('adoption_requests')
      .update({ status: 'approved', decision_note, updated_at: ts })
      .eq('id', request.id).eq('status', 'pending')
      .select('*').maybeSingle();
    if (aErr || !approved) {
      // Applicant withdrew in the meantime - put the listing back.
      const { error: revertErr } = await supabase.from('adoption_listings')
        .update({ status: listing.status, adopted_by: null, updated_at: nowIso() })
        .eq('id', listing.id);
      if (revertErr) console.error('adoption: reverting listing after failed approval failed:', revertErr.message);
      invalidateAdoptionListings();
      if (aErr) throw aErr;
      return fail(res, 409, 'This application was withdrawn before it could be approved');
    }

    const { data: others, error: oErr } = await supabase
      .from('adoption_requests')
      .update({ status: 'rejected', decision_note: AUTO_REJECT_NOTE, updated_at: ts })
      .eq('listing_id', listing.id).eq('status', 'pending').neq('id', request.id)
      .select('id');
    if (oErr) console.error('adoption: auto-reject failed:', oErr.message);

    res.json({ success: true, request: approved, listing: adoptedListing, auto_rejected: others?.length || 0 });
  } catch (err) {
    handle(res, err);
  }
};

module.exports = {
  getListings,
  getListing,
  getMyListings,
  createListing,
  updateListing,
  deleteListing,
  applyToListing,
  submitRequest,
  getMyRequests,
  withdrawRequest,
  getRequests,
  updateRequestStatus,
  _internal: { parseListingFields, parseApplication, adoptionPathFromUrl, sanitizeSearch, parseUrlList },
};
