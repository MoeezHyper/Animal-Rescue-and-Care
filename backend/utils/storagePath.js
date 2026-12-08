// Mapping between our Supabase Storage public URLs and bucket paths.
// Kept free of the Supabase client so it can be used anywhere.

const bucketName = () => process.env.SUPABASE_BUCKET || 'animal-rescue';

/**
 * Path inside our bucket for one of our public URLs, or null for anything
 * else (external URLs, other buckets). With `prefix`, only paths under that
 * folder are returned (e.g. 'adoptions/').
 */
const storagePathFromUrl = (url, { prefix } = {}) => {
  const marker = `/storage/v1/object/public/${bucketName()}/`;
  const idx = typeof url === 'string' ? url.indexOf(marker) : -1;
  if (idx === -1) return null;
  let path;
  try {
    path = decodeURIComponent(url.slice(idx + marker.length).split('?')[0]);
  } catch {
    return null; // malformed %-escape
  }
  if (!path || (prefix && !path.startsWith(prefix))) return null;
  return path;
};

module.exports = { bucketName, storagePathFromUrl };
