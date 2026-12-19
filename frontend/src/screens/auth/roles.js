// Roles people can pick for themselves (sign-up and the Google role screen).
// desc is the full line (role screen), short fits under a small tile (sign-up).
// Admin is never self-assigned; it is only listed in ROLE_LABELS for display.
export const ROLES = [
  {
    key: "user",
    label: "Pet Owner",
    icon: "paw",
    tone: "mint",
    desc: "Track your pet's health, nutrition, and vaccinations",
    short: "Care for my pets",
  },
  {
    key: "vet",
    label: "Veterinarian",
    icon: "medkit",
    tone: "sky",
    desc: "Manage appointments and provide medical care",
    short: "Run vet visits",
  },
  {
    key: "ngo",
    label: "NGO Worker",
    icon: "business",
    tone: "peach",
    desc: "Coordinate rescues and manage adoption listings",
    short: "Rescues and adoptions",
  },
];

export const ROLE_LABELS = {
  user: "Pet Owner",
  vet: "Veterinarian",
  ngo: "NGO Worker",
  admin: "Admin",
};

export const isSelectableRole = (key) => ROLES.some((r) => r.key === key);
