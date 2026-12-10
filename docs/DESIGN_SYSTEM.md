# joehub design system

Written Nov 30, 2026, with the v10 brand (approved by Joe on Nov 30) and the launch screen; depth, loading, and motion added Dec 1 with XL. This is the one design reference: every screen PR is checked against the cohesion checklist at the end. Finance's screen-by-screen rules are in `docs/FINANCE_DESIGN.md`.

The feel is Muji: calm, intentional, and obvious once used. One accent color, quiet type, and nothing decorative.

## Color roles

Defined once in `web/app/globals.css` (light, then redefined once for dark) and named in `web/tailwind.config.cjs`. Screens use the role, never a hex value.

| Role | Light | Dark | Used for | Classes |
| --- | --- | --- | --- | --- |
| Brand fill (Tangerine) | `#FF7A00` | `#FFB03A` | Only these (full list below). **Never a text color** (2.6:1 on white). | `bg-brand`, `text-on-brand` for text on it |
| Accent text | `#A84E00` | `#FFC14A` | Links, text actions (Edit, Add, Manage), the selected tab's icon and label, the Corrected mark. | `text-accent` |
| Warn | `#C4161C` | `#FF4D4D` | What needs attention: errors, overdue, over a cap or plan, Stale, delete. | `text-warn`, `bg-warn` + `text-on-warn` |
| Gain | `#0B7A52` | `#5EECBC` | Positive money only: income, money in, a rise in net worth. | `text-gain`, `bg-gain` |
| Ink, muted, page, surface, line | v9 values | v9 values | Text, quiet text, backgrounds, hairlines. Ink fill is the selected option in a segmented control or chip row, a done check, and a secondary filled button (Mark done, Remove checked). | `text-ink`, `bg-ink text-page`, … |

- **Every use of the brand fill:** (1) the one primary action on a view: Add, Save, Retry, Continue, Sign in, and the round add buttons on Tasks and Grocery; (2) the selected nav state: the tab pill at 14%, the Finance tab underline, and Spending's category filter underline; (3) a switch that is on (Paid, Hide from net worth); (4) the selected-row wash (`--selected-row`, 10% light and 16% dark); (5) progress: Overview's pace bar under Spent this month (warn once over plan), a bot's progress bar on a task, and the 2px refresh bar; (6) the bot card wash on a task a bot is working on (`bg-brand/[0.12]`); (7) the mark. Anything else in Tangerine is a bug.
- Older names point at the roles, so screens built on them follow: `finance-primary` is accent, `finance-positive` is gain, `finance-dining` and `finance-warning` are warn, `--chart-positive` is gain, `--chart-negative` is warn. New code uses the role names.
- Every text role is at least 4.5:1 on the page and on surfaces in both themes, and every fill has a text color that passes on it. `web/tests/brand.test.mjs` checks this.
- Category colors (buckets, goals, account types) are a data palette, not roles. Some of them are green (Groceries, cash accounts, one goal color). That overlap is known and is revisited screen by screen in the Finance calm-down. Accounts and Goals no longer show theirs (Goals since Dec 6: progress is muted ink).

## Type, spacing, surfaces

- **Type:** Outfit on Tasks, Grocery, Finance, Settings, and sign-in; DM Sans elsewhere. Sizes are `meta` 13, `body` 15, `section` 17, and `title` 24 (rem, so they scale). Weights are 400 and 500, with 600 only for the selected tab. Hierarchy comes from size, weight, and muted color.
- **Spacing:** the 4px scale in the Tailwind config. The phone gutter is 20px (`px-5`); tap targets are at least 44px.
- **Surfaces:** page, then surface cards (radius 20, 1px line), then sheets (radius 28 at the top) on phone and side panels on desktop. Rows are separated by hairlines. Depth comes from the levels below, never from per-screen shadows.
- **Field groups and fact rows** (`web/components/FieldGroup.tsx`, Dec 2 with TG): an edit sheet groups its fields into a few raised cards (`FieldGroup`, the `.card` surface) with hairlines between rows. Free text (a title, notes) is bare under a small muted label; a picked value (date, priority, status, list, quantity, section) is an inline row: icon and label on the left, the value in a quiet `bg-page` well on the right, every well the same width. A focused row takes a faint ink wash (`.field-row`). Delete is its own row at the bottom, set apart, in warn with a trash icon, and still asks first. A detail panel shows its facts the same way (`FactRow`: icon, muted label, value on the right; overdue in warn), then notes, then its one filled action (ink, such as Mark done). Created dates are small muted text under the groups.

## Depth

Four levels, defined once in `globals.css` (light, then redefined for dark) and named in Tailwind (`shadow-raised`, `shadow-floating`, `shadow-overlay`; the old `shadow-lg`, `-xl`, `-2xl` point at them). They are applied in the shared pieces: `.card` and the skeleton `Card`, the tab bar in `AppShell`, `OverlayPanel`, `Sheet`, and `ConfirmDialog`.

| Level | Used for | Light | Dark |
| --- | --- | --- | --- |
| Page | The background | Flat | Flat |
| Raised | Cards and row groups | `--shadow-raised`: two soft layers, 4–6% | A faint top highlight, no drop shadow |
| Floating | The tab bar, the round add buttons | `--shadow-bar` (cast upward) and `--shadow-floating` | Top highlight and a hairline edge |
| Overlay | Sheets, side panels, dialogs | `--shadow-overlay`: edge, near, and far layers | Top highlight and a hairline edge |

- **Glass:** the tab bar (`.glass-bar`, `--glass-bar`, 90% light and 92% dark), phone side panels, and the short phone sheets (`.glass-overlay`, 94%) are translucent over `--glass-filter` (`saturate(1.4) blur(24px)`). Full-height form sheets are solid: a blur that large, moving through the whole rise, is the costliest thing on an older iPhone. Nothing else blurs, and no two blurs ever stack. Muted text on glass takes its AA value, and every text role passes AA even with ink or the brand fill solid behind it (`tests/depth.test.mjs`). Without `backdrop-filter`, or with reduced transparency, glass is the solid surface. Desktop side panels sit beside the content and stay solid.
- **Scrim:** `.scrim` (`--scrim`) dims the page behind a sheet, panel, or dialog, so it recedes. It does not blur, so it never stacks a second blur under a glass panel. The strip beside a phone panel still closes it.

## Motion

Tokens in `globals.css`, mirrored in `web/lib/motion.mjs` and the Tailwind `duration-*` and `ease-*` names:

| Token | Value | For |
| --- | --- | --- |
| `--motion-quick` | 120ms | Small state changes, and every transition under reduced motion |
| `--motion-base` | 240ms | Fades and hand-offs, such as the launch screen leaving |
| `--motion-slow` | 320ms | Things that travel: sheets and panels |
| `--ease-standard` | `cubic-bezier(0.32, 0.72, 0, 1)` | Movement (the curve sheets and panels already use) |
| `--ease-fade` | `cubic-bezier(0.2, 0, 0, 1)` | Opacity |

Under `prefers-reduced-motion`, nothing moves: fades get shorter and transforms are off. Motion animates only `transform` and `opacity`, and nothing blocks taps while it runs.

## Loading and transitions

- **Timing:** a screen shows nothing below its header for the first 180ms, so a fast load has no skeleton flash. After that its skeleton fades in and stays at least 400ms from when it appeared, then hands over at once (`lib/skeleton-gate.mjs`). A failed load ends the skeleton the same way, and the error with Retry takes its place. The header, tabs, and tab bar never wait.
- **Arrive together:** content arrives in one reveal (`.reveal`: fade plus a 6px rise over `--motion-base`, started 40ms in so the skeleton dissolves into it rather than dipping to blank). It plays once per load: a background refresh changes figures in place. A figure that lands later, such as Overview's Bills, fades in place once (`.reveal-soft`); a first load waits up to 300ms for it, but never past the skeleton's 180ms point.
- **Skeletons:** match the real layout row for row (bones sit in boxes as tall as the text line), and share one shimmer: the same 105° band, speed, and shape in both themes, in `--skeleton` and `--skeleton-shine`. It rests under reduced motion.
- **Continuity:** phone sheets rise from the bottom (`--motion-slow`, `--ease-standard`), phone panels slide in from the right, desktop panels slide within their column, docked sheets and dialogs (every confirm included) settle in with an 8px rise (a rise, not a scale, so controls keep their size), and the scrim fades in behind. Tab and Finance tab switches keep the header still while the new content reveals; the tab pill cross-fades. No View Transitions: they hold a frozen picture of the old screen until the new one is ready, which would make a slow tab feel stuck, and Safari's support is recent.
- **Refresh:** pulling down at the top of the page refreshes Tasks, Grocery, Jobs and the Finance screens (one shared hook, `web/lib/use-pull-refresh.ts`). A small quiet spinner shows under the top edge, and the screen's own load runs, so its usual error or offline state applies. It never starts while a sheet is open or a load is running, and it never overwrites an open edit. It also holds back Safari's own pull-to-reload for that touch, so only one refresh happens. From 1024px up there is no gesture: a 44px "Refresh" icon button sits in the header. Nothing polls; screens also reload on open, focus and return.
- **Reduced motion:** reveals, skeletons, sheets, and dialogs become 120ms fades; panels fade in place; the shimmer stops.

## Brand

- **Mark:** the V1 Cut tile, a rounded square with a square notch, turned so the notch sits top-left, in the brand fill. **Wordmark:** "joehub" drawn as strokes with a rounded-square o, so it never waits for a font. Both are in `web/components/Brand.tsx`, with geometry in `web/lib/brand.mjs`. The wordmark replaces the "joehub" eyebrow in screen headers, in the muted color.
- **Icons:** `node scripts/brand-icons.mjs` (in `web/`) draws the favicon, `app/icon.svg` (with a dark-mode fill), the 180px `app/apple-icon.png` that the iPhone home-screen shortcut shows, and the manifest's 192, 512, and maskable PNGs.
- **Not standalone:** the manifest uses `display: "browser"` and there is no Apple web-app meta tag. Standalone mode on iOS gives the home-screen app its own cookie jar and changes the Google sign-in redirect. Turning it on is a separate decision for Joe.

## Launch screen

The first frame of a cold load: the mark over the wordmark on the page color, with `joehub v0.NN` small at the bottom. It is server-rendered at the top of `<body>`, and a script in `<head>` sets the saved theme before first paint, so there is no flash. Once the app has hydrated and the first screen sets `data-ready`, it fades out over `--motion-base` and is removed. It waits at least 350ms from navigation start (no flash on fast loads) and at most 1s after hydration, and a CSS animation hides it at 4s even if JavaScript never runs (`web/lib/launch.mjs`). It takes taps while it is up, so nothing reaches the controls under it, and lets them through as it starts to leave (or at the 4s fallback). It never appears on client-side navigation or on a full load from a joehub page (a same-origin referrer, such as Caps Save reloading Spending), it is skipped when `/signin` shows an error, and it shows no account data.

## Cohesion checklist

Every screen PR, in light and dark, at 390 and 1280:

1. Colors come from the roles above: no hex values in screens, green only for gains, Tangerine never as text.
2. At most one brand-filled action per view. Other filled buttons are ink.
3. The header is the wordmark eyebrow, the title, and at most one text action in accent.
4. The number that matters comes first, and rows follow the one-row pattern in `FINANCE_DESIGN.md`.
5. Loading, empty, error-with-Retry, and offline states exist where they matter. Skeletons match the content's shape, and content arrives in one `.reveal`.
6. Motion uses the tokens, moves only transform and opacity, and respects reduced motion. Depth comes from the four levels, not new shadows.
7. Text passes AA and tap targets are at least 44px.
8. No control looks real when it does nothing.
