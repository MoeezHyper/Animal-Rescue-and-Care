// "Dr. Sara Ahmed" from a vet's name, without doubling it when the vet
// already typed the title ("Dr. Sara" or "dr sara" stay as they are).
export function withDr(name) {
  const n = String(name ?? '').trim();
  if (!n) return '';
  return /^dr\b\.?/i.test(n) ? n : `Dr. ${n}`;
}

export default withDr;
