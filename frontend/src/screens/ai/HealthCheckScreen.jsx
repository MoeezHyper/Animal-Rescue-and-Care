// "Who is this check for?" and "What do you want to check?" in one screen.
//
// A health check = WHO x WHAT (see ./checks.js):
//   WHO step:  your cats and dogs, then "Another cat" / "Another dog" (quick checks)
//   WHAT step: Mood check, Eye check, Breed check for the pet or species already picked
//
// Route params: { check?, petId?, petName?, petSpecies?, petAvatar?, species? }
//   check and (pet or species) known -> straight to the scan screen (replace)
//   only the pet or species known    -> WHAT step
//   otherwise                        -> WHO step (with or without a check preset)
// Each step is its own stack entry, so Back walks back one step at a time.
// Nothing is ever preselected.
import React, { useEffect, useMemo, useRef } from "react";
import { StyleSheet, Text, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useTheme } from "../../context/ThemeContext";
import { petApi } from "../../api/index";
import { useCachedQuery } from "../../hooks/useCachedQuery";
import { qk, TTL } from "../../utils/queryKeys";
import {
  Avatar,
  Button,
  Card,
  PawLoader,
  PetFace,
  Screen,
  ScreenHeader,
  SectionTitle,
  Skeleton,
} from "../../ui";
import { CheckIcon, ScanTargetBar, useScanTarget } from "./aiUi";
import {
  CHECKS,
  CHECK_ORDER,
  aiSpecies,
  changeTarget,
  isAiPet,
  openChooser,
  openScan,
  petParams,
  possessive,
  scanRouteFor,
  speciesLabel,
} from "./checks";

const fetchPets = () => petApi.getAll().then((r) => r?.data?.pets || []);

// "Not one of my pets" quick check cards.
const QUICK_OPTIONS = [
  { species: "cat", title: "Another cat", caption: "A stray or a friend's cat. Saved to Quick checks.", tone: "sky" },
  { species: "dog", title: "Another dog", caption: "A stray or a friend's dog. Saved to Quick checks.", tone: "butter" },
];

// WHAT step descriptions (pet name or quick species filled in).
const describeCheck = (k, { petName, species, isQuick }) => {
  if (k === "mood") return isQuick ? `Hear how this ${species} is feeling` : `Hear how ${petName} is feeling`;
  if (k === "eye") return "Look for common eye problems";
  return isQuick ? "Find the most likely breed" : `Find ${possessive(petName)} likely breed and save it to the profile`;
};

export default function HealthCheckScreen({ navigation, route }) {
  const { theme, type, radius, space } = useTheme();
  const params = route?.params || {};
  const check = CHECKS[params.check] ? params.check : null;
  const routePetId = params.petId != null && params.petId !== "" ? String(params.petId) : null;
  const quickSpecies = routePetId ? null : aiSpecies(params.species);

  // A pet that came in without its species (old callers) is looked up in the
  // cached pet list. The WHO step always needs the list, so it is only skipped
  // when the params already say a cat or dog.
  const needsLookup = Boolean(routePetId && !params.petSpecies);
  const knownSpecies = routePetId ? aiSpecies(params.petSpecies) : quickSpecies;
  const petsQ = useCachedQuery(qk.pets(), fetchPets, { ttl: TTL.pets, enabled: !knownSpecies });
  const pets = useMemo(() => (Array.isArray(petsQ.data) ? petsQ.data : []), [petsQ.data]);
  const lookupPet = routePetId ? pets.find((p) => String(p.id) === routePetId) || null : null;
  const petSpeciesRaw = params.petSpecies || lookupPet?.species || "";
  const targetSpecies = routePetId ? aiSpecies(petSpeciesRaw) : quickSpecies;

  // Which step to show. A pet that is not a cat or dog (or not found) falls
  // back to the WHO step.
  let step = "who";
  if (needsLookup && !targetSpecies && petsQ.loading) step = "loading";
  else if (targetSpecies) step = check ? "redirect" : "what";

  const target = useScanTarget(route, targetSpecies);

  // check + who known: go straight to the scan screen.
  const redirectedRef = useRef(false);
  useEffect(() => {
    if (step !== "redirect" || redirectedRef.current) return;
    const scanRoute = scanRouteFor(check, targetSpecies);
    if (!scanRoute) return;
    redirectedRef.current = true;
    const next = routePetId
      ? petParams({
          id: routePetId,
          name: params.petName || lookupPet?.name || "",
          species: petSpeciesRaw,
          avatar_url: params.petAvatar || lookupPet?.avatar_url || null,
        })
      : {};
    navigation.replace(scanRoute, next);
  }, [step, check, targetSpecies, routePetId, params.petName, params.petAvatar, lookupPet, petSpeciesRaw, navigation]);

  if (step === "loading" || step === "redirect") {
    return (
      <Screen scroll={false} pattern>
        <View style={styles.center}>
          <PawLoader />
        </View>
      </Screen>
    );
  }

  const headerArt = check ? <CheckIcon check={check} size={26} /> : undefined;

  // ─── WHAT step ────────────────────────────────────────────────────────────
  if (step === "what") {
    const isQuick = !routePetId;
    const petName = target.petName;
    const pet = isQuick
      ? null
      : { id: routePetId, name: petName, species: petSpeciesRaw, avatar_url: target.petAvatar };
    return (
      <Screen pattern>
        <ScreenHeader
          title={isQuick ? "Quick check" : `Check on ${petName}`}
          subtitle="What do you want to check?"
          emoji="🩺"
          tone="lavender"
        />
        <ScanTargetBar target={target} onChange={() => changeTarget(navigation, undefined)} />

        {CHECK_ORDER.map((k, i) => {
          const c = CHECKS[k];
          const p = theme.pastel[c.tone] || theme.pastel.lavender;
          const desc = describeCheck(k, { petName, species: targetSpecies, isQuick });
          return (
            <Card
              key={k}
              index={i}
              onPress={() =>
                isQuick ? openScan(navigation, { check: k, species: targetSpecies }) : openScan(navigation, { check: k, pet })
              }
              accessibilityLabel={isQuick ? c.name : `${c.name} for ${petName}`}
              accessibilityHint={`${desc}. ${c.needs}.`}
              style={styles.rowCard}
            >
              <View style={[styles.bubble, { backgroundColor: p.bg, borderRadius: radius.md }]}>
                <CheckIcon check={k} size={24} />
              </View>
              <View style={styles.flex1}>
                <Text style={[type.title, { color: theme.text }]} numberOfLines={1}>
                  {c.name}{' '}
                </Text>
                <Text style={[type.small, { color: theme.textSecondary, marginTop: 2 }]}>{desc}</Text>
                <View style={styles.needsRow}>
                  <Ionicons name={c.needsIcon} size={13} color={theme.textMuted} />
                  <Text style={[type.caption, styles.flex1, { color: theme.textSecondary }]}>{c.needs}</Text>
                </View>
              </View>
              <Ionicons name="chevron-forward" size={18} color={theme.textMuted} />
            </Card>
          );
        })}
      </Screen>
    );
  }

  // ─── WHO step ─────────────────────────────────────────────────────────────
  // Cats and dogs first, then other pets (greyed out), each in API order.
  const aiPets = pets.filter(isAiPet);
  const otherPets = pets.filter((p) => !isAiPet(p));
  const failed = Boolean(petsQ.error) && !petsQ.hasData;

  const pickPet = (pet) => (check ? openScan(navigation, { check, pet }) : openChooser(navigation, { pet }));
  const pickSpecies = (species) =>
    check ? openScan(navigation, { check, species }) : openChooser(navigation, { species });

  const petCard = (p, i, enabled) => {
    const kind = aiSpecies(p.species);
    const caption = enabled
      ? `${speciesLabel(kind) || p.species || "Pet"}${p.breed ? ` · ${p.breed}` : ""}`
      : "AI checks support cats and dogs";
    const body = (
      <>
        <Avatar uri={p.avatar_url} name={p.name} species={p.species} size={48} />
        <View style={styles.flex1}>
          <Text style={[type.title, { color: theme.text }]} numberOfLines={1}>
            {p.name}{' '}
          </Text>
          <Text style={[type.small, { color: theme.textSecondary }]} numberOfLines={1}>
            {caption}
          </Text>
        </View>
        {enabled ? <Ionicons name="chevron-forward" size={18} color={theme.textMuted} /> : null}
      </>
    );
    if (enabled) {
      return (
        <Card
          key={p.id}
          index={i}
          onPress={() => pickPet(p)}
          accessibilityLabel={`${check ? `${CHECKS[check].name} for ` : "Check "}${p.name}`}
          style={styles.rowCard}
        >
          {body}
        </Card>
      );
    }
    return (
      <View
        key={p.id}
        accessible
        accessibilityLabel={`${p.name}, AI checks support cats and dogs`}
        accessibilityState={{ disabled: true }}
        style={styles.dimmed}
      >
        <Card index={i} style={styles.rowCard}>
          {body}
        </Card>
      </View>
    );
  };

  return (
    <Screen pattern>
      <ScreenHeader
        title={check ? CHECKS[check].name : "New health check"}
        subtitle="Who is this check for?"
        art={headerArt}
        emoji={check ? undefined : "🩺"}
        tone="lavender"
      />

      <SectionTitle title="Your pets" />

      {petsQ.loading ? (
        <>
          <Skeleton height={76} radius={radius.lg} style={styles.skeleton} />
          <Skeleton height={76} radius={radius.lg} style={styles.skeleton} />
        </>
      ) : failed ? (
        <View style={[styles.infoRow, { backgroundColor: theme.warningSoft, borderRadius: radius.md }]}>
          <Ionicons name="cloud-offline-outline" size={16} color={theme.warning} />
          <Text style={[type.small, styles.flex1, { color: theme.text }]}>
            Couldn't load your pets. You can still run a quick check.
          </Text>
          <Button title="Retry" icon="refresh" size="sm" variant="soft" onPress={petsQ.refetch} />
        </View>
      ) : pets.length === 0 ? (
        <View style={[styles.infoRow, { backgroundColor: theme.surfaceAlt, borderRadius: radius.md }]}>
          <Ionicons name="paw-outline" size={16} color={theme.textMuted} />
          <Text style={[type.small, styles.flex1, { color: theme.textSecondary }]}>
            No pets yet. Add a pet to keep their checks in one place.
          </Text>
        </View>
      ) : (
        <>
          {aiPets.map((p, i) => petCard(p, i, true))}
          {otherPets.map((p, i) => petCard(p, aiPets.length + i, false))}
        </>
      )}

      <View style={[styles.dividerRow, { marginTop: space.lg }]}>
        <View style={[styles.dividerLine, { backgroundColor: theme.border }]} />
        <Text style={[type.caption, { color: theme.textMuted }]}>Not one of my pets{' '}</Text>
        <View style={[styles.dividerLine, { backgroundColor: theme.border }]} />
      </View>

      {QUICK_OPTIONS.map((opt, i) => {
        const p = theme.pastel[opt.tone];
        return (
          <Card
            key={opt.species}
            index={pets.length + i}
            tint={opt.tone}
            elevated={false}
            onPress={() => pickSpecies(opt.species)}
            accessibilityLabel={check ? `${CHECKS[check].name} for ${opt.title.toLowerCase()}` : opt.title}
            accessibilityHint={opt.caption}
            style={styles.rowCard}
          >
            <View style={[styles.quickBubble, { backgroundColor: theme.surface, borderRadius: radius.lg }]}>
              <PetFace species={opt.species} size={40} />
            </View>
            <View style={styles.flex1}>
              <Text style={[type.title, { color: p.fg }]}>{opt.title}{' '}</Text>
              <Text style={[type.small, { color: theme.text, marginTop: 2 }]}>{opt.caption}</Text>
            </View>
            <View style={[styles.arrow, { backgroundColor: theme.surface }]}>
              <Ionicons name="chevron-forward" size={18} color={p.fg} />
            </View>
          </Card>
        );
      })}
    </Screen>
  );
}

const styles = StyleSheet.create({
  flex1: { flex: 1 },
  center: { flex: 1, alignItems: "center", justifyContent: "center" },
  rowCard: { flexDirection: "row", alignItems: "center", gap: 12 },
  dimmed: { opacity: 0.5 },
  bubble: { width: 48, height: 48, alignItems: "center", justifyContent: "center" },
  quickBubble: { width: 56, height: 56, alignItems: "center", justifyContent: "center" },
  arrow: { width: 32, height: 32, borderRadius: 16, alignItems: "center", justifyContent: "center" },
  needsRow: { flexDirection: "row", alignItems: "center", gap: 5, marginTop: 6 },
  skeleton: { marginVertical: 6 },
  infoRow: { flexDirection: "row", alignItems: "center", gap: 8, padding: 12, marginVertical: 6 },
  dividerRow: { flexDirection: "row", alignItems: "center", gap: 10, marginBottom: 6 },
  dividerLine: { flex: 1, height: StyleSheet.hairlineWidth },
});
