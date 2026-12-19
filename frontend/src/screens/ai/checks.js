// The three AI health checks (Mood, Eye, Breed) and who they are for.
// Pure JS (no React Native imports) so lists, notifications and tests can use it.
//
// A check = WHO x WHAT:
//   WHO:  one of your pets (cat or dog), or a quick check ("Another cat/dog").
//         A pet's species always comes from the pet.
//   WHAT: Mood check (sound), Eye check (photo), Breed check (photo).
//
// Route names (all in HomeStack, see navigation/MainNavigator.js):
//   HealthCheck (+ aliases EmotionDetection / EyeDisease / BreedDetection) = chooser
//   EmotionDetectionCat|Dog, EyeDiseaseCat|Dog, BreedDetectionCat|Dog      = scan screens
//   AllPredictions { petId } = a pet's history; AllPredictions {} = Quick checks

export const CHECK_ORDER = ["mood", "eye", "breed"];

export const CHECKS = {
  mood: {
    key: "mood", name: "Mood check", icon: "mic-outline", iconFamily: "ion", tone: "lavender",
    input: "audio", needs: "Needs a short sound, about 10 seconds", needsIcon: "mic-outline",
    typePrefix: "emotion", chooserAlias: "EmotionDetection",
    routes: { cat: "EmotionDetectionCat", dog: "EmotionDetectionDog" },
  },
  eye: {
    key: "eye", name: "Eye check", icon: "eye-outline", iconFamily: "ion", tone: "sky",
    input: "image", needs: "Needs a close-up photo of one eye", needsIcon: "camera-outline",
    typePrefix: "eye_disease", chooserAlias: "EyeDisease",
    routes: { cat: "EyeDiseaseCat", dog: "EyeDiseaseDog" },
  },
  breed: {
    key: "breed", name: "Breed check", icon: "dna", iconFamily: "mci", tone: "butter",
    input: "image", needs: "Needs a clear photo of the face", needsIcon: "camera-outline",
    typePrefix: "breed", chooserAlias: "BreedDetection",
    routes: { cat: "BreedDetectionCat", dog: "BreedDetectionDog" },
  },
};

export const CHOOSER_ROUTE = "HealthCheck";
export const CHOOSER_ROUTES = ["HealthCheck", "EmotionDetection", "EyeDisease", "BreedDetection"];

// "Cat", " cat " -> "cat"; "Dog" -> "dog"; anything else (rabbit, "", null) -> null.
export const aiSpecies = (s) => {
  const v = String(s ?? "").trim().toLowerCase();
  return v === "cat" || v === "dog" ? v : null;
};
export const isAiPet = (pet) => Boolean(pet && aiSpecies(pet.species));
// First cat or dog in API order (newest first), or null.
export const firstAiPet = (pets) => (Array.isArray(pets) && pets.find(isAiPet)) || null;
export const otherSpecies = (s) => (s === "cat" ? "dog" : "cat");
export const speciesLabel = (s) => (s === "dog" ? "Dog" : s === "cat" ? "Cat" : "");
export const possessive = (name) => `${name || "Your pet"}'s`;

export const scanRouteFor = (check, species) => CHECKS[check]?.routes[aiSpecies(species)] || null;

// "EyeDiseaseCat" or "EyeDisease" -> "eye"; anything else -> null.
export const checkFromRouteName = (name) =>
  CHECK_ORDER.find((k) => Object.values(CHECKS[k].routes).includes(name) || CHECKS[k].chooserAlias === name) || null;

// "eye_disease_cat" -> "eye"; "breed" -> "breed"; "emotion_dog" -> "mood".
export const checkForPredictionType = (type) => {
  const t = String(type || "");
  return CHECK_ORDER.find((k) => t === CHECKS[k].typePrefix || t.startsWith(`${CHECKS[k].typePrefix}_`)) || null;
};

// "eye_disease_cat" -> "cat"; generic "breed" -> result.species ("Dog" -> "dog") or null.
export const speciesOfType = (type, result) => {
  const m = /_(cat|dog)$/.exec(String(type || ""));
  return m ? m[1] : aiSpecies(result?.species);
};

// checkTitle("eye_disease_cat") -> "Eye check"
// checkTitle("eye_disease_cat", { withSpecies: true }) -> "Cat eye check"
// Unknown type -> the type with "_" as spaces; empty -> "Health check".
export const checkTitle = (type, { withSpecies = false, result } = {}) => {
  const check = checkForPredictionType(type);
  if (!check) {
    const raw = String(type || "").trim();
    return raw ? raw.replace(/_/g, " ") : "Health check";
  }
  const name = CHECKS[check].name;
  if (!withSpecies) return name;
  const label = speciesLabel(speciesOfType(type, result));
  return label ? `${label} ${name.toLowerCase()}` : name;
};

// Route params for a pet check. The only place they are built.
export const petParams = (pet) => ({
  petId: String(pet.id),
  petName: pet.name || "",
  petSpecies: pet.species || "",
  petAvatar: pet.avatar_url || null,
});

// ─── Navigation helpers ──────────────────────────────────────────────────────
// All targets are in HomeStack; `navigation` is the screen's own navigation prop.

// Opens the scan screen for a pet (species from the pet) or a quick check.
// Returns false when there is no scan for that species (e.g. a rabbit).
export function openScan(navigation, { check, pet, species, extra } = {}) {
  const s = pet ? aiSpecies(pet.species) : aiSpecies(species);
  const route = scanRouteFor(check, s);
  if (!route) return false;
  navigation.push(route, { ...(pet ? petParams(pet) : {}), ...(extra || {}) });
  return true;
}

// Opens the chooser: WHO step (nothing known), or WHAT step (pet or species known).
export function openChooser(navigation, { check, pet, species } = {}) {
  const s = aiSpecies(species);
  navigation.push(CHOOSER_ROUTE, {
    ...(check ? { check } : {}),
    ...(pet ? petParams(pet) : {}),
    ...(s ? { species: s } : {}),
  });
}

// "Change" on a scan screen or on the chooser WHAT step. If the screen right below
// is the WHO step for the same check, go back to it; otherwise replace this screen
// with a WHO step.
export function changeTarget(navigation, check) {
  const state = navigation.getState?.();
  const routes = state?.routes || [];
  const prev = routes[(state?.index ?? routes.length - 1) - 1];
  const prevIsWho = prev && CHOOSER_ROUTES.includes(prev.name) && !prev.params?.petId && !prev.params?.species;
  if (prevIsWho && (prev.params?.check || null) === (check || null)) {
    navigation.goBack();
    return;
  }
  navigation.replace(CHOOSER_ROUTE, check ? { check } : {});
}

// Quick check "Check as a dog": same media, other species, runs at once.
export function switchSpecies(navigation, { check, species, media }) {
  const route = scanRouteFor(check, species);
  if (route) navigation.replace(route, { ...(media || {}), autoRun: true });
}

export const openHistory = (navigation, pet) =>
  navigation.push("AllPredictions", { petId: String(pet.id), petName: pet.name || "", petSpecies: pet.species || "" });

export const openQuickChecks = (navigation) => navigation.push("AllPredictions", {});
