# UI Guide: Integrated Animal Welfare and Rescue System

The design system lives in `src/ui/`. Follow this guide literally when restyling a screen.
Goal: **clean, soft, rounded, friendly** - brand green, pastel accents, gentle motion, small cute touches (paws, mascots, warm microcopy). Never cluttered, never childish.

---

## 0. Ground rules (read first)

1. **Do not change behaviour.** Keep API calls, state, navigation route names, params, role checks, and the wording of buttons/labels users act on (e.g. `Save`, `Retry`, `Book Appointment`, `Back`). You may add decorative / explanatory text (subtitles, empty-state messages).
2. **Import from the barrel:** `import { Screen, ScreenHeader, Button, Card } from '../ui';` (`'../../ui'` from nested folders). The old paths `../components/Button|Card|Input|Badge|ErrorState|ErrorBoundary` still work (they re-export from `src/ui`), but new code uses `../ui`.
3. **Colours only from the theme.** No new hex codes in screens. Use `theme.onPrimary` / `onAccent` / `onError` for text on coloured fills (they flip in dark mode).
4. **Typography from `type`.** Spread a preset (`type.h2`) instead of hand-writing `fontSize` + `fontWeight`.
5. **Animations from the helpers** (`enteringFor`, `FadeInView`, `AnimatedListItem`, `Card index`, and the presets `enter`, `fadeIn`, `exitFade`, `layoutMove`, `sheetIn`/`sheetOut`, `popCute`). Do not import RN `Animated`. **Sleek, not bouncy:** structural UI never uses `.springify()`, `ZoomIn` or `springBouncy`; see "Motion helpers".
6. **Keep accessibility:** every icon-only button gets `accessibilityLabel`; don't put light text on pastel fills (use the pastel's `fg`).
7. **Light + dark must both work.** Use theme keys; never assume white backgrounds.

---

## 1. Theme API

```js
import { useTheme } from '../context/ThemeContext';
const { theme, type, font, space, radius, shadow, motion, pastel, pastelFor, isDark, toggleTheme } = useTheme();
```

| key | what |
|---|---|
| `theme` (alias `colors`) | colour palette for the current mode (below) |
| `type` | typography presets - spread into `style` |
| `font` | `{ regular, semibold, bold, extrabold }` font-family names (undefined if fonts failed - then add `fontWeight`) |
| `space` | spacing scale |
| `radius` | corner radii |
| `shadow` | `{ none, sm, md, lg, glow(hex) }` style objects (`boxShadow`) |
| `motion` | durations (`fast 150 · base 200 · slow 280 · enter 220 · exit 160 · countUp 500`), springs (`spring`, `springSlide`, `springGentle`, `springRelease` - critically damped, no overshoot; `springPop` ~8% for cute moments only; `springBouncy` legacy alias of `springPop`), `pressIn 80`, `pressOut 160`, `pressScale 0.97`, `minPressScale 0.94`, `stagger 30`, `maxStagger 6`, `maxStaggerDelay 150`, `enterDistance 6`, `entranceWindow 600` - see "Motion helpers" |
| `pastel` | `{ mint, peach, sky, lavender, butter, rose }` → `{ bg, fg, border }` |
| `pastelFor(str)` | stable pastel *name* for any string (pet name, id) |
| `isDark`, `toggleTheme` | unchanged |
| `fontsLoaded` | boolean |

`useThemeSafe()` = same but never throws (only for things that may render outside `ThemeProvider`).

### 1.1 Colours (`theme.*`)

Original keys (still valid everywhere): `background, surface, card, primary, primaryLight, accent, text, textSecondary, border, success, warning, error, tabBar, icon`.

Added keys:

| key | use |
|---|---|
| `primaryDark` | pressed/emphasis green |
| `primarySoft` | slightly stronger green tint than `primaryLight` |
| `onPrimary` | text/icon colour on a `primary` fill (white in light, deep green in dark). **Use this instead of `'#fff'` on primary.** |
| `onAccent` / `onError` | text/icon colour on an `accent` / `error` fill |
| `textMuted` | placeholders, timestamps, disabled text |
| `surfaceAlt` | subtle grouped background (inputs rows, segmented track) |
| `borderStrong` | outlined cards, dividers that must be visible |
| `info` | informational blue |
| `successSoft / warningSoft / errorSoft / infoSoft` | tinted backgrounds for banners & icon bubbles |
| `overlay` | modal scrim |
| `skeleton / skeletonHighlight` | placeholders |
| `pattern` | paw-pattern colour |
| `tabBarActive / tabBarInactive` | tab bar |
| `status[statusKey]` | `{ bg, fg }` for backend statuses (used by Badge) |
| `pastel[name]` | `{ bg, fg, border }` |

### 1.2 Pastels - when to use which

| pastel | meaning / where |
|---|---|
| `mint` | health, success, "my pets", nutrition goals met, default tone |
| `peach` | food & nutrition, warmth, donations raised |
| `sky` | vets, appointments, medical records, info |
| `lavender` | AI checks (emotion / breed / eye), adoption "adopted" |
| `butter` | reminders, vaccinations due, pending, highlights |
| `rose` | adoption & love (hearts), urgent rescue, alerts (soft) |

Rules: one pastel per card/tile; text/icons on a pastel use that pastel's `fg`; at most ~3 different pastels visible in one viewport; feature tiles on dashboards cycle through pastels in the order above.

### 1.3 Typography (`type.*`, Nunito)

| preset | size/line | weight | use |
|---|---|---|---|
| `display` | 32/38 | 800 | welcome/hero only |
| `h1` | 26/32 | 800 | screen title (ScreenHeader does this) |
| `h2` | 22/28 | 800 | big card titles, success headlines |
| `h3` | 18/24 | 700 | section titles (SectionTitle) |
| `title` | 16/22 | 700 | card titles, list item names |
| `body` | 15/22 | 400 | paragraphs |
| `bodyStrong` | 15/22 | 600 | emphasised body, values |
| `small` | 13/18 | 400 | secondary lines, meta |
| `smallStrong` | 13/18 | 600 | labels |
| `caption` | 12/16 | 600 | timestamps, helper text |
| `overline` | 11/14 | 800, uppercase, tracking 1 | tiny section kickers ("TODAY") |
| `button` | 15/20 | 700 | custom pressables |
| `number` | 28/32 | 800 | stats |

```js
<Text style={[type.title, { color: theme.text }]}>{pet.name}</Text>
<AppText variant="small" color="textSecondary">Last fed 2h ago</AppText>
```

**Global default font:** `App.js` imports `src/ui/applyGlobalFont` first. It redefines `react-native`'s `Text` getter to a wrapper that maps `fontWeight` → the matching Nunito face (400 → Regular, 500/600 → SemiBold, 700/bold → Bold, 800/900 → ExtraBold) and leaves styles with an explicit `fontFamily` alone. So **existing `<Text style={{ fontWeight: '700' }}>` already renders in Nunito Bold** - you don't have to touch every Text. (`Text.defaultProps` does not work on RN 0.83 / React 19; the Text module's default export is read-only - hence the index-getter approach.) `TextInput` is **not** patched: use `Input`, or add `{ fontFamily: font.regular }` to raw `TextInput`s.

When using `type.*` (which already sets the font family), don't add `fontWeight` - pick a different preset or `font.bold` instead.

### 1.4 Spacing (`space.*`, 4-pt grid)

`xxs 2 · xs 4 · sm 8 · md 12 · lg 16 · xl 20 · xxl 24 · xxxl 32 · huge 48 · screen 20`

- Screen horizontal padding: `space.screen` (Screen does it).
- Gap between cards in a list: `space.md` (Card already has `marginVertical: 6`).
- Inside cards: `space.lg` padding (Card default 16).
- Between sections: `space.xxl` (SectionTitle has `marginTop: 20`).
- Use `gap` on rows instead of margins on children.

### 1.5 Radii (`radius.*`)

`xs 6 · sm 10 · md 14 · lg 18 · xl 24 · xxl 32 · pill 999`

- Buttons, inputs, icon bubbles: `md` (14)
- Cards, sheets, images inside cards: `lg` (18)
- Hero/banners: `xl` (24)
- Chips, badges, avatars, segmented pill: `pill`
- Nested radius = outer radius − padding (e.g. image in a 16-padded `lg` card → `radius.xs`–`sm`).

### 1.6 Shadows (`shadow.*`)

`shadow.sm` small controls, `shadow.md` cards (Card default), `shadow.lg` floating things (tab bar, toasts, FAB), `shadow.glow(theme.primary)` primary CTA. Dark mode shadows are subtle - borders carry the separation there. Spread into style: `style={[styles.box, shadow.md]}`.

---

## 2. Components (all from `'../ui'`)

### Screen
Safe-area aware container. **Replaces** `<ScrollView contentContainerStyle={{ padding: 20, paddingTop: 60 }}>` and `<View style={{ flex: 1, backgroundColor: theme.background }}>`.

| prop | default | |
|---|---|---|
| `scroll` | `true` | ScrollView (`false` → plain View, for FlatList screens) |
| `refreshing`, `onRefresh` | – | pull-to-refresh (brand-tinted) |
| `pattern` | `false` | faint paw prints in the background (use on dashboards, auth, empty-ish screens) |
| `padded` | `true` | horizontal 20 |
| `edges` | `['top']` | safe-area edges. Screens inside tabs: default. Auth / full-screen: `['top','bottom']` |
| `keyboard` | `true` | iOS KeyboardAvoidingView |
| `header`, `footer` | – | fixed nodes above/below scroll area (footer = sticky CTA) |
| `contentContainerStyle`, `style`, `scrollRef`, `scrollProps` | | `scrollProps={{ passY, onPass }}` (with `onRefresh`) tells when the page scrolls past a height |

```jsx
<Screen refreshing={refreshing} onRefresh={onRefresh} pattern>
  <ScreenHeader title="My Pets" emoji="🐾" subtitle="Everyone's health at a glance" />
  …
</Screen>

// FlatList screen
const pad = useScreenPadding();          // { paddingHorizontal, paddingTop (safe), paddingBottom }
<Screen scroll={false} padded={false} edges={[]}>
  <FlatList contentContainerStyle={pad} ListHeaderComponent={<ScreenHeader … />} … />
</Screen>
```

### ScreenHeader
Large-title header. Back pill ("‹ Back") shows automatically when the stack can go back.
Props: `title`, `subtitle`, `emoji` (in a pastel bubble), `tone` (bubble pastel, default `mint`), `mascot` (`cat|dog|paw|bowl|heart|oops`, 64 px at right), `back` (force true/false), `onBack` (custom handler - keep any existing custom back logic here), `backLabel` (`'Back'`), `right` (node, e.g. IconButton), `compact` (small centred title for detail screens).
```jsx
<ScreenHeader title="Find a Vet" emoji="🩺" tone="sky" subtitle="Trusted care, a tap away" />
<ScreenHeader title="Report Details" compact right={<Badge status={report.status} />} />
```
Also exported: `BackButton({ onPress, label })`.

### Button
Props (old ones unchanged): `title, onPress, variant, size, loading, disabled, style, icon` + new `iconRight, fullWidth, textStyle, onLongPress, accessibilityLabel, accessibilityHint, testID`.
- `variant`: `primary` (main CTA, one per view) · `secondary` (white/surface w/ border) · `outline` (green border) · `ghost` (transparent, soft green outline) · `soft` (green tint fill) · `danger` · `accent` (blue)
- `size`: `sm | md | lg`
- `icon` / `iconRight`: **Ionicons name string** (`"add-circle"`) or an element.
- `loading` shows a spinning paw next to the (kept) title and disables presses.
```jsx
<Button title="Save" icon="checkmark-circle" loading={saving} onPress={save} fullWidth />
<Button title="Cancel" variant="secondary" size="sm" onPress={close} />
```

### Card
Props (old unchanged): `children, style, elevated` + `onPress, onLongPress, disabled, tint (pastel), outlined, padding, index (stagger entrance), animated, accessibilityLabel`.
- With `onPress` it becomes a pressable with a subtle press dip (0.985, eased in and out, no spring-back) → **replace** `<TouchableOpacity><Card>…</Card></TouchableOpacity>` with `<Card onPress={…} accessibilityLabel="…">`.
- `index={i}` fades in with a 6 px rise **once per screen** (first 6 items, 30 ms stagger, only during the screen's entrance window - never again on tab switches, filters or refreshes).
```jsx
<Card onPress={() => navigation.navigate('PetDetail', { petId })} index={i} accessibilityLabel={`Open ${pet.name}`}>…</Card>
<Card tint="butter">Vaccine due in 3 days</Card>
```

### Input
Old props unchanged (`label, placeholder, value, onChangeText, secureTextEntry, keyboardType, autoCapitalize, leftIcon, rightIcon, error, multiline, numberOfLines, style`) + `hint`, `inputStyle`, and any other TextInput prop passes through (`maxLength`, `editable`, `onBlur`, `returnKeyType`, `onSubmitEditing`…). `leftIcon`/`rightIcon` accept an Ionicons name. Animated focus ring + glow; error text fades in.
```jsx
<Input label="Pet name" placeholder="e.g. Bella" leftIcon="paw-outline" value={name} onChangeText={setName} error={errors.name} />
```

### Badge / StatusPill
`<Badge status="pending" />`, `<Badge label="BOOKABLE" status="available" />` (old API) + `tone` (pastel instead of status), `dot`, `icon` (Ionicons), `size="sm"`. Dark-mode aware. In a row next to text or an icon add `inRow`, otherwise it sits at the top of the row.

### Chip
`label, selected, onPress, icon (Ionicons), tone, size ('sm'|'md'), disabled, style`. Animated fill; checkmark when selected. Use for filters, species pickers, time slots.
```jsx
<View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
  {['All','Dogs','Cats'].map(f => <Chip key={f} label={f} selected={filter===f} onPress={() => setFilter(f)} />)}
</View>
```

### SegmentedTabs
Gliding-pill tab switcher for in-screen tabs (220 ms ease-out, no overshoot). `options` (`[{ key, label, count?, icon? }]` or strings; `icon` is a small element, about 18 pt), `value`, `onChange`. Keep existing tab labels.

### IconButton
`name` (Ionicons), `accessibilityLabel` (**required**), `onPress`, `variant` (`soft`|`solid`|`surface`|`ghost`|`danger`), `size` (`sm`|`md`|`lg`|number), `color`, `family="mci"`, `badge` (number).

### StatCard
`value, label, icon (Ionicons) | emoji, tone, countUp, onPress, index`. Put 2–3 in a row: `<View style={{ flexDirection: 'row', gap: 12 }}>`.
`countUp` (numbers only) counts from 0 on the screen's first load (500 ms; not again on re-mounts) **and from the previous number whenever `value` changes** - so `0 → 12` after data loads animates too. The tween runs on the UI thread; only a tiny inner `<Text>` re-renders (≤ 20 times), never the card. Reduce Motion → final number at once.

### SectionTitle
`title, subtitle, emoji | icon, actionLabel, onAction`. Use above every group of cards.

### ListRow + Divider
`ListRow`: `icon | emoji, tone, title, subtitle, right, onPress, chevron, danger, disabled`. Pressable rows dip slightly (0.98) and dim while pressed (Android ripple kept). Group in `<Card padding={4}>` and separate with `<Divider inset />`. Perfect for Profile/settings menus.

### Avatar
`uri, name, emoji, species ('dog'|'cat'|…), size, tone, ring`. Photo → species emoji → initials → 🐾, on a stable pastel. Also `speciesEmoji(species)`.

### ProgressBar
`value (0..1), tone, color, height, showPaw`. Eases to its value (450 ms, no overshoot). Donation goals, calorie targets, vaccination completeness.

### EmptyState
`mascot ('cat'|'dog'|'paw'|'bowl'|'heart'|'oops'), emoji, title, message, action ({ label, onPress, icon?, variant? } or element), actionLabel+onAction, compact, tone`.
Motion: blob pops in gently → text fades in → action fades in; the mascot bobs 2× then rests; tapping the mascot makes it wiggle. All static with Reduce Motion.
```jsx
<EmptyState mascot="cat" title="No pets yet" message="Let's add your first furry friend!"
  action={{ label: 'Add Pet', icon: 'add', onPress: openAdd }} />
```

### ErrorState
Unchanged API: `message, onRetry, retrying, compact, style`. Now shows the "oops" mascot (full) or a soft red banner (compact).

### Loaders
- Loops (PawLoader, PawSpinner, Skeleton shimmer) run on the UI thread, **stop on unmount, pause while their screen is not focused** (covered by another stack screen / inactive tab), and show a static frame with Reduce Motion (PawLoader: a fading trail of resting paws; Skeleton: plain blocks). All Skeletons share **one** shimmer clock.
- `PawLoader` (`size: 'sm'|'md'|'lg'|number`, `color`, `label`) - walking paws, for sections/lists.
- `PawSpinner` (`size`, `color`) - tiny spinner (Button uses it).
- `FullScreenLoader` (`message`, `pattern`) - whole-screen first load.
- `Skeleton` (`width, height, radius`), `SkeletonCircle`, `SkeletonText` (`lines`), `SkeletonCard`, `SkeletonList` (`count`).
Rule: **lists/cards loading → `SkeletonList`**; a single block → `PawLoader`; initial whole screen with nothing to show → `FullScreenLoader`. Replace `ActivityIndicator` with these.

### Mascot
`<Mascot name="dog" size={120} animated wiggle={n} />` - SVG art with a short, gentle idle bob (2 cycles, then rests; off with reduced motion; cancelled on unmount). `wiggle`: optional number - each change plays a quick happy wiggle (~450 ms).

### PawIcon / PawPattern
`<PawIcon size={16} color={theme.primary} heart />` - use as bullet, accent, decoration. `<PawPattern color={theme.pattern} opacity={0.05} />` absolute background (Screen `pattern` does this).

### SuccessBurst
Celebration after a successful action (pet added, appointment booked, donation made, adoption applied). Put it inside a relatively positioned wrapper; `play` = incrementing number.
```jsx
const [burst, setBurst] = useState(0);
// on success: setBurst(n => n + 1);
<View><Button title="Save" … /><SuccessBurst play={burst} /></View>
```

### SuccessCheck
Animated "done!" state for forms: green disc pops in, the tick pops in, a halo ripples once and a `SuccessBurst` goes off around it. Props: `size (72)`, `play` (default `true` = on mount; a number replays on change), `burst (true)`, `tone` (pastel), `accessibilityLabel ('Success')`. Static check with Reduce Motion.
```jsx
{saved ? (
  <View style={{ alignItems: 'center', gap: 12 }}>
    <SuccessCheck size={80} />
    <Text style={[type.h2, { color: theme.text }]}>Appointment booked!</Text>
  </View>
) : <Form … />}
```

### Toast
`const toast = useToast(); toast.success('Pet saved!'); toast.error(msg); toast.info(msg); toast.show({ message, type, emoji, duration })`.
Slides down 12 px and fades in (240 ms ease-out, no overshoot), lifts away and fades on hide; static with Reduce Motion. Use for **non-blocking confirmations** ("Saved", "Reminder set"). Keep `Alert.alert` for confirmations that need a choice (delete?, sign out?) and for existing error alerts if the flow relies on them. Don't double up (no Alert + Toast for the same event).

### Motion helpers
**Motion language.** Structural UI (cards, lists, tabs, buttons, headers, sheets, chevrons, toasts, numbers) uses short ease-out timing (150–280 ms), small distances (6–8 px or a pure fade), **no overshoot, no spring wobble, no zoom-in**. Entrances play once, on a screen's first load. Cute motion is kept only where it means something: success check/burst, the pet profile avatar, paw loaders, empty-state/error mascots, the tab-bar paw, success screens' icons (`popCute`).

| use | preset |
|---|---|
| something arrives (card, section, result) | `entering={enter(delay)}` (220 ms fade + 6 px rise) |
| content swap / keyed number / photo / small icon | `entering={fadeIn(delay, ms)}` |
| something leaves | `exiting={exitFade(ms)}` |
| expand / collapse / remove | `layout={layoutMove}` (220 ms eased, never `.springify()`) |
| in-screen bottom sheet | `entering={sheetIn()} exiting={sheetOut()}` |
| success icon, mascot, badge count (cute only) | `entering={popCute(delay)}` (gentle 0.6 → 1.06 → 1) |
| chevrons, dots, custom values | `withTiming(v, timingConfig(200))` (eases with `EASE.out`) |

- `enteringFor(index, { from: 'down'|'up'|'right'|'fade'|'zoom', delay, spring })` → entering preset (220 ms, `EASE.enter`, 6 px rise; `right` slides 8 px; `fade`/`zoom` are a plain fade); returns `undefined` for index ≥ 6; stagger 30 ms, stagger part capped at `motion.maxStaggerDelay` (150 ms). `spring` is accepted and ignored. Skipped with Reduce Motion.
- `useEntranceAllowed(enabled = true)` → `true` only during the first `motion.entranceWindow` (600 ms) after the screen's first entrance (per route; a newly pushed screen starts again, a tab root animates once per session); `false` with Reduce Motion. `Card index`, `FadeInView`, `AnimatedListItem`, `QuickActionTile` and `StatCard countUp` already use it; call it yourself when you pass `enteringFor(i)` to a raw `Animated.View`: `entering={allowed ? enteringFor(i) : undefined}`.
- `popIn(delay)` → same as `popCute` (gentle pop). `exitFade(ms)` → short FadeOut for `exiting`.
- `EASE.out | enter | exit | inOut` → easing curves (bezier factories: fine for `withTiming` and builders' `.easing()`, **not inside a `Keyframe`** - use `Easing.out(Easing.cubic)` there).
- `timingConfig(duration, easing)` / `springConfig(motion.springX)` → configs for `withTiming` / `withSpring` that include `reduceMotion: ReduceMotion.System`. Use them in custom animations.
- `useLoopActive()` → `true` while the current screen is focused and Reduce Motion is off. Gate any custom loop with it.
- `<FadeInView index={i} from="up" delay={80}>` - wraps any block.
- `<AnimatedListItem index={index}>` - wrap FlatList `renderItem` output.
- `usePressScale(scale, disabled, { opacityTo, disabledOpacity })` + `AnimatedPressable` - for custom pressables: `const { animatedStyle, handlers } = usePressScale(); <AnimatedPressable {...handlers} style={[s, animatedStyle]} />`. 80 ms ease into the pressed scale, 160 ms ease back (no spring-back); the scale is clamped to ≥ 0.94 (use 0.97 buttons, 0.96 chips/tiles, 0.985 cards). `opacityTo` also dims while pressed (then pass `disabledOpacity` instead of a static disabled opacity - an animated opacity overrides a static one).

### Navigation
Already wired by `MainNavigator`/`AppNavigator` via `useTransitionOptions(theme)` → `{ stack, sheet, fade, tabs, reduceMotion }`: floating tab bar (`FloatingTabBar`: pill glides 240 ms ease-out, active icon grows slightly, paw accent pops in gently), iOS-style slide for every stack (critically-damped spring, ~300 ms, native driver, swipe-back on iOS), sheet (slide-up) transition for forms (`BookAppointment, VaccinationRecordForm, PostAdoption, ApplyForAdoption, Donate, CampaignForm, VetProfileEdit`), fade + slight scale-up (0.97 → 1, 220/180 ms) for `DonationReceipt` and `ResetPassword`, 150 ms cross-fade between tabs. With the OS Reduce Motion setting (live, via `useReduceMotionSetting()`) every transition becomes a 150 ms cross-fade and tabs switch instantly. Inactive tabs use `freezeOnBlur` (no re-renders while hidden). The static `buildStackScreenOptions / sheetScreenOptions / fadeScreenOptions` exports still exist. All screens are header-less → every screen must render a `ScreenHeader` (or its own hero). `ScreenHeader` has no entrance of its own (the stack transition already moves it).

The tab bar is laid out below the screens (not floating over them), so screens do **not** need extra bottom padding for it.

---

## 3. Animation rules

- **Short, calm, no bounce.** 150–280 ms ease-out timing for structural UI (cards, lists, tabs, buttons, sheets, chevrons, toasts, numbers). No `.springify()`, no `ZoomIn`, no `springBouncy`, no selection "pops". `springPop` / `popCute` only for the cute moments (§4).
- **UI thread, transform + opacity only.** Never animate `width/height/top/left/margin` (ProgressBar slides a full-width fill with `translateX`; SegmentedTabs/tab-bar pills use `translateX`). No `setInterval`/`requestAnimationFrame` + `setState` animations.
- **Entrance once.** The screen header does not animate (the stack transition is the movement). Lists: first ≤ 6 items fade + rise 6 px (`Card index` / `AnimatedListItem` / `FadeInView`), 30 ms apart (stagger capped at 150 ms), and **only during the screen's entrance window** (`useEntranceAllowed`, 600 ms after its first entrance) - tab switches, filters, refreshes and list re-mounts show content instantly. Later items appear instantly so long lists never wait.
- **Press feedback everywhere:** Buttons, Cards with `onPress`, Chips, IconButtons already dip subtly (eased in and out, never past rest). Custom pressables use `usePressScale` (0.96–0.985; never below 0.94).
- **State changes:** colour/fill transitions via Chip/SegmentedTabs/Input. Use `layoutMove` only for lists/sections where items are inserted/removed or expand.
- **Celebrate rarely:** SuccessBurst only for real milestones (create/book/donate/adopt), not for every save.
- **No infinite loops** except loaders (PawLoader, PawSpinner, Skeleton) - and those pause off-screen (`useLoopActive`). Mascots bob 2× then stop. Cancel (`cancelAnimation`) anything long-running in an effect cleanup.
- **Reanimated only** (UI thread). No RN `Animated`, no `setInterval` animations.
- **Reduce Motion everywhere:** built-in components already do. Custom code: pass `timingConfig()/springConfig()` (or `reduceMotion: ReduceMotion.System`) to `withTiming/withSpring`, add `.reduceMotion(ReduceMotion.System)` to layout animations / Keyframes (or use `enteringFor/enter/fadeIn/exitFade/popCute`), and render a static frame for loops (`useLoopActive()`).
- **Hit targets ≥ 44 pt:** Chip (`sm`/`md`), Button `sm`, SegmentedTabs, ErrorState Retry and BackButton add `hitSlop` to reach it; keep custom pressables ≥ 44 pt (or add `hitSlop`).

---

## 4. Cute-touch guidelines

- **Paw motifs:** `PawIcon` as list bullets, next to section titles, in empty chips; `pattern` on dashboards and auth screens. Max one decorative paw cluster per viewport.
- **Mascots:** every empty list and error gets an `EmptyState`/`ErrorState` mascot. Mapping: pets/general → `cat`; welcome/success → `dog`; nutrition → `bowl`; adoption/donations → `heart`; brand/onboarding → `paw`; errors → `oops`.
- **Cute motion (only here):** `SuccessCheck`/`SuccessBurst` on real successes, success-screen icons (`popCute(0/140/220)`), the pet profile `PetHeroAvatar`, paw loaders, `EmptyState`/`ErrorState` mascots (gentle float, wiggle on tap), the tab-bar paw, `IconButton` badge counts, the AI result hero bubble. Everything else stays sleek.
- **Emojis:** OK in titles (ScreenHeader `emoji`), chips, and avatars; one per element, never in button labels you didn't already have.
- **Microcopy tone:** warm, short, encouraging, second person. Keep actionable labels unchanged; add friendly subtitles/empty messages:
  - "No pets yet. Let's add your first furry friend!"
  - "All caught up! No vaccines due 🎉"
  - "No appointments yet. Your vet is just a tap away."
  - "Nothing reported nearby. The streets are paws-itively calm."
  - "No meals logged today. Hungry tummies are waiting!"
  - Errors: "Oops! Ruff moment." + the real message + Retry.
  - Loading: "Fetching treats…", "Waking up the pups…".
- Don't overdo puns: ≤ 1 per screen. Medical/vet/admin content stays clear and professional (no jokes next to diagnoses or emergency reports).

---

## 5. How to migrate a screen - checklist

1. Imports: replace `../components/{Button,Card,Input,Badge,ErrorState}` with `import { … } from '../ui'`; remove now-unused RN imports (`ActivityIndicator`, `TouchableOpacity`, `RefreshControl`…).
2. Root: `<View style={{flex:1, backgroundColor}}> + <ScrollView contentContainerStyle={{padding:20, paddingTop:60}}>` → `<Screen refreshing onRefresh>`. FlatList screens → `<Screen scroll={false} padded={false} edges={[]}>` + `contentContainerStyle={useScreenPadding()}`. Delete `paddingTop: 60` styles.
3. Header: replace `← Back` TouchableOpacity + title Text with `<ScreenHeader title="…" emoji="…" subtitle="…" />`. Keep the same title text; keep any custom back behaviour via `onBack`.
4. Text: replace ad-hoc `fontSize/fontWeight` with `type.*` presets (`[type.title, { color: theme.text }]`). Colours from theme keys; `'#fff'` on primary → `theme.onPrimary`.
5. Cards: `<TouchableOpacity><Card>` → `<Card onPress accessibilityLabel>`; add `index={i}` in lists; use `tint` for category tiles; use `StatCard` for numbers.
6. Lists: wrap items in `AnimatedListItem` (or `Card index`). Sections → `SectionTitle`.
7. Loading: `ActivityIndicator` → `SkeletonList` / `PawLoader` / `FullScreenLoader`.
8. Empty: plain "No X" text → `EmptyState` with mascot + friendly message (+ action if the screen already has that action).
9. Errors: keep `ErrorState` (now styled) or inline banners via `ErrorState compact`.
10. Filters/tabs: custom tab buttons → `SegmentedTabs`; filter pills → `Chip`. Status → `Badge`.
11. Forms: `Input` with `leftIcon`, `hint`, `error`; primary CTA `Button fullWidth` (optionally in `Screen footer`). Keep validation & submit logic.
12. Success moments: optional `SuccessBurst` / `toast.success` (don't remove existing Alerts that the flow depends on).
13. Icons: emoji icons in buttons/rows may become Ionicons (`icon="calendar-outline"`); icon-only → `IconButton` with `accessibilityLabel`.
14. Check dark mode mentally: no hard-coded whites/greys.
15. Verify: parse with @babel/parser (jsx), scope-check (no undefined identifiers / unused imports), and the screen still renders the same data and actions.

---

## 6. Android gotchas (verified on the emulator)

- **No positive `letterSpacing` on short, content-sized labels** (buttons, pills): Android clips the last glyph ("Track" → "Trac"). Negative tracking on big titles is fine. `type.overline` keeps tracking - give it room (don't put it in a tight content-sized pill).
- **Text inside a row next to an icon:** give the Text `flex: 1` (not just `flexShrink: 1`) or Android may measure it too narrow and cut words.
- **Overlays that must sit above siblings** (SuccessBurst, badges on icons): need `zIndex` + `elevation`, and `collapsable={false}` if the view has no background (Fabric flattens layout-only views). SuccessBurst already does this; just don't wrap it in a parent with `overflow: 'hidden'`.
- **Reanimated layout animations vs. transforms:** don't put `entering` on the same view that also has an animated `transform` (press scale). `Card` handles this for you (entrance on an outer wrapper, press scale inside).
- Reanimated names: `FadeInDown` starts 25 px **below** and rises; `FadeInUp` starts **above** and drops (used for the top toast).

### iOS gotchas (verified on the emulator)

- **Never use `adjustsFontSizeToFit`:** iOS can collapse the text to 4 pt. Use `FitText` for one-line numbers and titles; let other text wrap.
- **Never fade a gradient to `'transparent'`:** on iOS that is transparent black and leaves dark smears. Use the same colour at 0 alpha, `hexToRgba(color, 0)`.
- **Number keypads have no return key:** `Input` adds a Done button above them for you.
- **`Switch` sits at the top of its row:** give it `alignSelf: 'center'` and `ios_backgroundColor`.
- **A dashed border on one side only is not drawn:** use a dashed border on all sides and clip it (`DashedLine` in DonationReceiptScreen).
- **Autocorrect rewrites names:** `Input` turns it off for one-line fields. Long notes keep it.
- **Uploads get Apple's file type:** iOS ignores the `type` in FormData, so a .wav arrives as `audio/vnd.wave`. Add such names to `TYPE_ALIASES` in `backend/middleware/upload.js`.

### Android: short labels wrapping

- **Cause:** Android measures Nunito text (worst with the 600 SemiBold face in `type.caption` / `type.smallStrong`) up to ~0.5 px narrower than it draws it. When a Text is content-sized (its box shrinks to the text: centred rows, `alignSelf` centring, auto-width pills/badges/chips/buttons), the box comes out a hair too small and Android pushes the last word to a second line ("Tap a card for" / "details") or ellipsises it under `numberOfLines={1}`.
- **Convention:** end every short, content-sized one-line label with a trailing space child: `<Text ...>Tap a card for details{' '}</Text>` or `<Text ...>{label}{' '}</Text>`. Android counts the space when measuring but lets trailing whitespace hang when drawing, so the text fits on one line; the visual change is nil (at most ~1.5 dp of centring).
- Not needed for full-width block text, Text with `flex: 1`, or long paragraphs meant to wrap. `Badge`, `Chip`, `Button`, `SegmentedTabs`, `FloatingTabBar`, `SectionTitle`, `ScreenHeader` (back label), `PawLoader`, `EmptyState` (title), `ErrorState` and the `Input` show/hide toggle already do this; add it yourself only for hand-rolled labels in screens.
