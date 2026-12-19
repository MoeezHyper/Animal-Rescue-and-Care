// Phone helpers that depend on the country (pure).
import { COUNTRIES } from './regionData';

/**
 * A tel: link for tap-to-call, or null when there is nothing to dial.
 * '+44 (0)20 7946 0958' -> 'tel:+442079460958' (the "(0)" after a country code
 * is only dialled from inside the country).
 */
export const telUri = (phone) => {
  if (phone === null || phone === undefined) return null;
  let s = String(phone).trim();
  s = s.replace(/^(\+\d{1,3})[\s-]*\(0\)/, '$1');
  const lead = s.startsWith('+') ? '+' : '';
  const digits = s.replace(/[^0-9]/g, '');
  if (digits.length < 3) return null;
  return `tel:${lead}${digits}`;
};

const EXAMPLES = {
  PK: '+92 300 1234567',
  GB: '+44 20 7946 0958',
  US: '+1 555 123 4567',
  CA: '+1 555 123 4567',
  AE: '+971 50 123 4567',
  SA: '+966 50 123 4567',
  IN: '+91 98765 43210',
  AU: '+61 412 345 678',
};

/** Placeholder for a phone field in `country`. */
export const phonePlaceholder = (country) => {
  if (EXAMPLES[country]) return EXAMPLES[country];
  const dial = COUNTRIES[country]?.dial;
  return dial ? `+${dial} 123 456 789` : 'Include your country code';
};

/** Placeholder for a clinic name: 'e.g. PetCare Clinic, Lahore'. */
export const clinicPlaceholder = (country) => {
  const city = COUNTRIES[country]?.city;
  return city ? `e.g. PetCare Clinic, ${city}` : 'e.g. PetCare Clinic';
};
