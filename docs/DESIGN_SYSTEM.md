# joehub design system

Rewritten Dec 18, 2026 (story DS) from Joe's own design system, which he adopted as the direction for the whole app. The v10 roles (Nov 30), depth, loading and the launch screen (XL, Dec 1) carry over. This is the one design reference: every screen PR is checked against the cohesion checklist at the end. The redesign (FU) moves screens onto it one PR at a time; until a screen is rebuilt, its older rules in `docs/FINANCE_DESIGN.md` still describe it.

joehub reads like a scoreboard: **one number, one picture, one next move** per screen. It is mostly used on an iPhone.

## The three signatures

Use these on every screen. They are what makes it joehub.

- **The cut corner.** The mark is a rounded square with its top-left quarter cut away, so it hints at a J. `HeroCard` has the same cut, and the cut always holds the clock or the count: "7 days to payday", "3 left today". The capture button in the tab bar is the mark with a plus in it.
- **Slanted ticks.** Progress leans forward 14 degrees. `Ticks` for a hero gauge or a count of things, `ProgressBar` for a row, `StackBar` for a split. Never round the ends into pills.
- **Fields that fill.** `FillTile` is its own chart: the color rises as the money, the list or the streak does.

## What to say

- Lead with the number. The label is two or three words: "Safe to spend", "Left to spend", "To get".
- One short caption per block at most. If the picture says it, drop the caption.
- Sentence case, plain words, no exclamation marks: "All sorted." "Day's done." "Under in all four."
- Buttons say what happens: "Sort", "Start this plan", "Clear 2". Not "Submit" or "OK".
- Errors say what is safe, then what to do: "Finance didn't load. Your data is safe."
- Write "joehub" in lowercase. No emoji anywhere: use an `Icon`.

## Color

Defined once in `web/app/globals.css` (light, then redefined once for dark) and named in `web/tailwind.config.cjs`. Screens use the role, never a hex value. `web/tests/brand.test.mjs` and `web/tests/design-system.test.mjs` check the values and contrast.

| Role | Light | Dark | Used for | Tailwind |
| --- | --- | --- | --- | --- |
| `page`, `surface`, `well` | `#F5F6F4`, `#FFFFFF`, `#EEF0EC` | `#0E1310`, `#161D18`, `#222B25` | Screen background; cards, tiles, rows, sheets; quiet controls on a surface (chip and segmented tracks, inputs, bar tracks) | `bg-page`, `bg-surface`, `bg-well` |
| `ink`, `on-ink` | `#1F2A24`, `#FFFFFF` | `#ECF1EE`, `#0E1310` | Main text. Ink is also the fill for the next move, the selected chip and the selected day, with `on-ink` text | `text-ink`, `bg-ink text-on-ink` |
| `muted`, `muted-strong` | `#6B746E`, `#56605A` | `#8C978F`, `#A3ADA6` | Quiet text: `muted` on surface; `muted-strong` on page, well and glass. `muted-aa` is the older name for `muted-strong` | `text-muted`, `text-muted-strong` |
| `line`, `line-strong` | `#E6E8E4`, `#858D87` | `#616B63`\*, `#616B63` | Decorative hairlines; edges that carry meaning (checkboxes, inputs, axis and zero lines) | `border-line`, `border-line-strong` |
| `brand` (Tangerine), `on-brand` | `#FF7A00` | `#FFB03A` | Fill only, never text (2.6:1 on white) | `bg-brand text-on-brand` |
| `accent` | `#A84E00` | `#FFC14A` | Links, text actions, the selected tab label | `text-accent` |
| `warn`, `on-warn` | `#C4161C` | `#FF4D4D` | Over budget, overdue, broken, delete. Always with a word or an icon | `text-warn`, `bg-warn text-on-warn` |
| `gain`, `on-gain` | `#0B7A52` | `#5EECBC` | Money in and gains only. Nothing else is green | `text-gain` |
| `hero`, `on-hero`, `hero-muted` | `#1F2A24`, `#FFFFFF`, `#A9B5AD` | `#222C26`, `#ECF1EE`, `#A3ADA6` | The HeroCard block, its number, its labels | `bg-hero`, `text-on-hero`, `text-hero-muted` |
| `hero-mid`, `hero-low` | `#8FA096`, `#4B5A51` | `#83938A`, `#465249` | Second and last segment of a hero gauge (low is also its empty ticks). Pair with a label | `bg-hero-mid`, `bg-hero-low` |

\* The design system's dark `line` is `#2A332D`. Existing screens still use `line` for control edges, so dark `line` stays `#616B63` until they move to `line-strong`; then it drops.

- **Tangerine** is for the capture tile, the one primary action inside a sheet or flow, the selected tab wash, progress, and the mark. On a screen with a tab bar, the next move is an **ink** button, because the capture tile already holds the Tangerine.
- **Data palette.** Buckets, goals and areas take `data-blue`, `data-gold`, `data-cyan`, `data-pink`, `data-violet` in that order; everything else is `data-slate`. Groceries and the Jobs area are blue, Dining gold, Gas and the Grocery area cyan, Fun and the Journal area pink, Shopping violet; Home, Other and unsorted slate. A bucket keeps its color everywhere. Data colors are fills, rings and icons, never body text, and never alone: pair them with the icon and the name.

| | Light | Dark |
| --- | --- | --- |
| `data-blue` | `#1E6FE0` | `#3F86EE` |
| `data-gold` | `#A87400` | `#B98A1E` |
| `data-cyan` | `#0E93B5` | `#22A6C6` |
| `data-pink` | `#C2337F` | `#D9488F` |
| `data-violet` | `#6B3FD0` | `#8A63EE` |
| `data-slate` | `#64748B` | `#8494AB` |

- **Older names follow the roles.** The `--cat-*` category colors point at the data palette (groceries blue, dining gold, transport cyan, shopping violet, loan pink, subscriptions and utilities slate, income gain), so none of them is green any more. `finance-primary` is accent, `finance-positive` is gain, `finance-dining` and `finance-warning` are warn.
- **Contrast.** Every text role is at least 4.5:1 where it is used: ink and `muted-strong` on page, surface and well; `muted` on surface; accent, warn and gain on page and surface; `on-hero` and `hero-muted` on hero; each `on-*` on its fill. The one exception: `muted` on page in light is 4.45:1, so only text 22px and up uses it there. `line-strong` and the data colors are at least 3:1 on surface.

## Type

Outfit, at 400, 500 and 600. **Weight 600 is for numbers and titles.** The older screens still use DM Sans outside Tasks, Grocery, Finance and Settings; they move to Outfit as they are rebuilt.

| Style | Size / line | Weight | Use | Tailwind |
| --- | --- | --- | --- | --- |
| `score` | 80 / 76, -0.05em | 600 | The one hero number on a screen | `text-score` |
| `figure` | 32 / 34, -0.035em | 600 | Tile and card numbers | `text-figure` |
| `figure-sm` | 20 / 24 | 500 | Numbers in rings, legends, small tiles | `text-figure-sm` |
| `headline` | 28 / 31 | 600 | The next task or the verdict in a hero; three lines at most | `text-headline` |
| `tab-title` | 22 / 28 | 600 | The section switcher that is also the title (unselected: 500, muted) | `text-tab-title` |
| `section` | 17 / 22 | 600 | Block titles | `text-section font-semibold` |
| body | 16 / 22 | 400 | Rows and paragraphs; row names 500 | `text-ui-16` |
| `meta` | 13 / 18 | 400 | The one caption a block may have | `text-meta` |

The dollar sign is small and raised so the digits win (`Money`, the `.ds-cur` class). Whole dollars everywhere; cents only in the transaction sheet, when there are some. Numbers are tabular.

## Space and depth

- **Space:** the 4px scale. Phone gutter 20 (`px-5`); blocks 12 apart (`space-y-3`), tiles 8 (`gap-2`); card padding 16; hero padding 20.
- **Corners** step down with size: `rounded-hero` 28 (hero, top of sheets, tab bar), `rounded-card` 20 (cards and tiles), `rounded-ds-md` 16 (small tiles, day cells), `rounded-ds-sm` 12 (icon tiles, inputs), `rounded-tick` 2 (ticks and bar ends), `rounded-pill` for buttons and chips. Tailwind's older `rounded-md` and `rounded-sm` keep their sizes.
- **Tap:** every target is at least 44px (`min-h-tap`). Rows are 60px (`min-h-row`).
- **Focus:** 2px of `ink`, 2px away (`.ds-focus`); on hero it is `on-hero`.
- **Depth:** cards use `shadow-raised`; the tab bar and the deck card `shadow-floating`; sheets and panels `shadow-overlay`. Values in light match the design system; dark keeps its top highlight and hairline (the design system's dark raised level is a full 1px edge, to revisit with the Now screen).
- **Glass:** the tab bar (`.glass-bar`, `--glass-bar`, 90% light and 92% dark), phone side panels, and the short phone sheets (`.glass-overlay`, 94%) are translucent over `--glass-filter` (`saturate(1.4) blur(24px)`). Full-height form sheets are solid: a blur that large, moving through the whole rise, is the costliest thing on an older iPhone. Nothing else blurs, and no two blurs ever stack. Muted text on glass takes its AA value, and every text role passes AA even with ink or the brand fill solid behind it (`tests/depth.test.mjs`). Without `backdrop-filter`, or with reduced transparency, glass is the solid surface. Desktop side panels sit beside the content and stay solid.
- **Scrim:** `.scrim` (`--scrim`) dims the page behind a sheet, panel, or dialog, so it recedes. It does not blur, so it never stacks a second blur under a glass panel. The strip beside a phone panel still closes it.

## Motion

| Token | Value | For |
| --- | --- | --- |
| `--motion-quick` | 120ms | Presses, checks, color changes |
| `--motion-base` | 240ms | Fades, reveals, ticks filling |
| `--motion-slow` | 320ms | Sheets, panels, deck cards that travel; bars and fields growing |
| `--ease-standard` | `cubic-bezier(0.32, 0.72, 0, 1)` | Anything that moves |
| `--ease-fade` | `cubic-bezier(0.2, 0, 0, 1)` | Opacity |

Mirrored in `web/lib/motion.mjs` and the Tailwind `duration-*` and `ease-*` names. Move only transform and opacity, except bars and fields, which grow. With reduced motion on, nothing moves: state changes land at once.

## Components

Shared pieces in `web/components/`, ported from the design system. Their gauge math is in `web/lib/design-system.mjs` and their CSS (the notch, ticks, bars, tiles) in `globals.css`. A preview with fictional data is at `/more/design` on previews and local dev; production redirects it.

- **`HeroCard`** `notch`, `label`, `value`, `caption`, `action`, children. One per screen. The notch is a `page`-colored block cut into the top-left with two radial-gradient joins; on another background pass `notchBg`. With no number, put a `headline` inside instead.
- **`Ticks`** `parts` `{value, color}`, `count`, `height`, `label`. Parts always fill exactly `count` ticks and a part with a value keeps at least one. Brand for the part that matters, neutrals for the rest; one tick per item when counting seven or fewer. `label` is what a screen reader hears, so it says the numbers.
- **`Legend`** under a three-part gauge: swatch, value, name.
- **`StackBar`** `parts` `{name, value, color, hatch}`, `label`. Fixed order; `hatch` is money without a job yet.
- **`ProgressBar`** `pct`, `color`, `label`. The bucket color; warn only when over.
- **`FillTile`** `icon`, `name`, `value`, `sub`, `pct`, `color`, `over`, `onClick`. 2 by 2 on phones, a row of four on desktop; the whole tile is the button. `over` turns it warn with the alert icon.
- **`ListRow`** `title`, `icon`, `color`, `ask`, `sub`, `value`, `valueClass`, `chevron`, `onClick`. The one row: icon, name, amount; 60px with a hairline between; one line under the name. `ask` outlines the icon for a guess to confirm.
- **`Moment`** takes the hero's place once, for something that really happened (a week under in every bucket, a goal at half or full, a debt cleared, all sorted). No confetti, never two a day.
- **`Money`** whole dollars with the raised sign.
- **`Icon`** the 24px line set at 1.8 stroke with round ends; glyphs in `web/lib/icons.mjs`. Ticket, undo, expand, offline and alert were drawn to match. Add a glyph there rather than an emoji or a one-off SVG.

## Loading and transitions

- **Timing:** a screen shows nothing below its header for the first 180ms, so a fast load has no skeleton flash. After that its skeleton fades in and stays at least 400ms from when it appeared, then hands over at once (`lib/skeleton-gate.mjs`). A failed load ends the skeleton the same way, and the error with Retry takes its place. The header, tabs, and tab bar never wait.
- **Arrive together:** content arrives in one reveal (`.reveal`: fade plus a 6px rise over `--motion-base`, started 40ms in so the skeleton dissolves into it rather than dipping to blank). It plays once per load: a background refresh changes figures in place. A figure that lands later, such as Overview's Bills, fades in place once (`.reveal-soft`); a first load waits up to 300ms for it, but never past the skeleton's 180ms point.
- **Skeletons:** match the real layout row for row (bones sit in boxes as tall as the text line), and share one shimmer: the same 105° band, speed, and shape in both themes, in `--skeleton` and `--skeleton-shine`. It rests under reduced motion.
- **Continuity:** phone sheets rise from the bottom (`--motion-slow`, `--ease-standard`), phone panels slide in from the right, desktop panels slide within their column, docked sheets and dialogs (every confirm included) settle in with an 8px rise (a rise, not a scale, so controls keep their size), and the scrim fades in behind. Tab and Finance tab switches keep the header still while the new content reveals; the tab pill cross-fades. No View Transitions: they hold a frozen picture of the old screen until the new one is ready, which would make a slow tab feel stuck, and Safari's support is recent.
- **Reduced motion:** reveals, skeletons, sheets, and dialogs become 120ms fades; panels fade in place; the shimmer stops.

## Brand

- **Mark:** the square tile with its top-left quarter cut away (Joe, Dec 18: the same tile with a larger notch), always in the brand fill and never turned. **Wordmark:** "joehub" drawn as strokes with a rounded-square o, in `ink` (or muted in a header). Both are in `web/components/Brand.tsx`, with geometry in `web/lib/brand.mjs`.
- **Icons:** `node scripts/brand-icons.mjs` (in `web/`) draws the favicon, `app/icon.svg` (with a dark-mode fill), the 180px `app/apple-icon.png` for the iPhone home screen, and the manifest's 192, 512 and maskable PNGs. The tile is nudged up-left by half its off-centre mass so it looks centred, and sits well inside the maskable safe zone.
- **Not standalone:** the manifest uses `display: "browser"` and there is no Apple web-app meta tag. Standalone mode on iOS gives the home-screen app its own cookie jar and changes the Google sign-in redirect. Turning it on is a separate decision for Joe.

## Launch screen

The first frame of a cold load: the mark over the wordmark on the page color, with `joehub v0.NN` small at the bottom. It is server-rendered at the top of `<body>`, and a script in `<head>` sets the saved theme before first paint, so there is no flash. Once the app has hydrated and the first screen sets `data-ready`, it fades out over `--motion-base` and is removed. It waits at least 350ms from navigation start (no flash on fast loads) and at most 1s after hydration, and a CSS animation hides it at 4s even if JavaScript never runs (`web/lib/launch.mjs`). It takes taps while it is up, so nothing reaches the controls under it, and lets them through as it starts to leave (or at the 4s fallback). It never appears on client-side navigation or on a full load from a joehub page (a same-origin referrer, such as Caps Save reloading Spending), it is skipped when `/signin` shows an error, and it shows no account data.

## Cohesion checklist

Every screen PR, in light and dark, on a phone and at 1280:

1. One hero, one gauge and filled tiles at most: one number, one picture, one next move.
2. Colors come from the roles: no hex values in screens, green only for money in, Tangerine never as text, data colors in palette order and never alone.
3. One Tangerine action per view at most; on a screen with a tab bar the next move is ink.
4. Numbers and titles at 600; the label is two or three words; one caption per block.
5. Rows are `ListRow`; progress is `Ticks`, `ProgressBar` or `StackBar`, slanted, never pill-ended.
6. Loading, empty, error (what is safe, then what to do) and offline states exist where they matter. Skeletons match the content's shape, and content arrives in one `.reveal`.
7. Motion uses the tokens, moves only transform and opacity (bars and fields grow), and stops under reduced motion. Depth comes from the levels, not new shadows.
8. Text passes AA, tap targets are at least 44px, rows 60px, focus is visible.
9. No emoji, no control that looks real when it does nothing, and only fictional data in code.
