// Breeds the AI Breed check can identify, by species, spelled exactly the way a
// Breed check writes them onto a pet (see formatBreedName in ondevice/vision.js),
// so a picked breed and an AI-detected breed always match.
import { CAT_BREED_CLASSES, DOG_BREED_CLASSES } from '../ondevice/rules';

export const MIXED_BREED = 'Mixed breed';

const titleWord = (w) => (w ? w[0].toUpperCase() + w.slice(1).toLowerCase() : w);

export function breedLabel(raw) {
  let name = String(raw);
  if (name.startsWith('cat_') || name.startsWith('dog_')) name = name.slice(4);
  if (name.endsWith('-cat')) name = name.slice(0, -4);
  return name.split(/[_-]/).map(titleWord).join(' ');
}

const sorted = (list) => list.map(breedLabel).sort((a, b) => a.localeCompare(b));

export const BREEDS = {
  cat: sorted(CAT_BREED_CLASSES),
  dog: sorted(DOG_BREED_CLASSES),
};

const kindOf = (species) => {
  const s = String(species || '').trim().toLowerCase();
  return s === 'cat' || s === 'dog' ? s : null;
};

/** Breed choices for a species: the AI breeds, then "Mixed breed". */
export function breedOptions(species) {
  const kind = kindOf(species);
  return kind ? [...BREEDS[kind], MIXED_BREED] : [];
}

/** True when `breed` is one of the other species' AI breeds (so it no longer fits). */
export function breedBelongsToOtherSpecies(breed, species) {
  const kind = kindOf(species);
  if (!kind || !breed) return false;
  const other = kind === 'cat' ? BREEDS.dog : BREEDS.cat;
  return other.includes(breed);
}
