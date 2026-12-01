# joehub design system

Written Nov 30, 2026, with the v10 brand (approved by Joe on Nov 30) and the launch screen. This is the one design reference: every screen PR is checked against the cohesion checklist at the end. Finance's screen-by-screen rules are in `docs/FINANCE_DESIGN.md`.

The feel is Muji: calm, intentional, and obvious once used. One accent color, quiet type, and nothing decorative.

## Color roles

Defined once in `web/app/globals.css` (light, then redefined once for dark) and named in `web/tailwind.config.cjs`. Screens use the role, never a hex value.

| Role | Light | Dark | Used for | Classes |
| --- | --- | --- | --- | --- |
| Brand fill (Tangerine) | `#FF7A00` | `#FFB03A` | The one primary action on a view (Add, Save, Continue, Retry), the selected nav state (tab pill, Finance tab bar, filter underline), a switch that is on, the selected-row wash, and the mark. **Never a text color** (2.6:1 on white). | `bg-brand`, `text-on-brand` for text on it |
| Accent text | `#A84E00` | `#FFC14A` | Links, text actions (Edit, Add, Manage), the selected tab's icon and label, the Corrected mark. | `text-accent` |
| Warn | `#C4161C` | `#FF4D4D` | What needs attention: errors, overdue, over a cap or plan, Stale, delete. | `text-warn`, `bg-warn` + `text-on-warn` |
| Gain | `#0B7A52` | `#5EECBC` | Positive money only: income, money in, a rise in net worth. | `text-gain`, `bg-gain` |
| Ink, muted, page, surface, line | v9 values | v9 values | Text, quiet text, backgrounds, hairlines. Ink fill is the selected option in a segmented control or chip row, a done check, and a secondary filled button (Mark done, Remove checked). | `text-ink`, `bg-ink text-page`, … |

- Older names point at the roles, so screens built on them follow: `finance-primary` is accent, `finance-positive` is gain, `finance-dining` and `finance-warning` are warn, `--chart-positive` is gain, `--chart-negative` is warn. New code uses the role names.
- Every text role is at least 4.5:1 on the page and on surfaces in both themes, and every fill has a text color that passes on it. `web/tests/brand.test.mjs` checks this.
- Category colors (buckets, goals, account types) are a data palette, not roles. Some of them are green (Groceries, cash accounts, one goal color). That overlap is known and is revisited screen by screen in the Finance calm-down.

## Type, spacing, surfaces

- **Type:** Outfit on Tasks, Grocery, Finance, Settings, and sign-in; DM Sans elsewhere. Sizes are `meta` 13, `body` 15, `section` 17, and `title` 24 (rem, so they scale). Weights are 400 and 500, with 600 only for the selected tab. Hierarchy comes from size, weight, and muted color.
- **Spacing:** the 4px scale in the Tailwind config. The phone gutter is 20px (`px-5`); tap targets are at least 44px.
- **Surfaces:** page, then surface cards (radius 20, 1px line), then sheets (radius 28 at the top) on phone and side panels on desktop. Rows are separated by hairlines. Shadows, translucency, and layered depth come next with XL, as shared tokens.

## Motion

Tokens in `globals.css`, mirrored in `web/lib/motion.mjs` and the Tailwind `duration-*` and `ease-*` names:

| Token | Value | For |
| --- | --- | --- |
| `--motion-quick` | 120ms | Small state changes, and every transition under reduced motion |
| `--motion-base` | 240ms | Fades and hand-offs, such as the launch screen leaving |
| `--motion-slow` | 320ms | Things that travel: sheets and panels |
| `--ease-standard` | `cubic-bezier(0.32, 0.72, 0, 1)` | Movement (the curve sheets and panels already use) |
| `--ease-fade` | `cubic-bezier(0.2, 0, 0, 1)` | Opacity |

Under `prefers-reduced-motion`, nothing moves: fades get shorter and transforms are off.

## Brand

- **Mark:** the V1 Cut tile, a rounded square with a square notch, turned so the notch sits top-left, in the brand fill. **Wordmark:** "joehub" drawn as strokes with a rounded-square o, so it never waits for a font. Both are in `web/components/Brand.tsx`, with geometry in `web/lib/brand.mjs`. The wordmark replaces the "joehub" eyebrow in screen headers, in the muted color.
- **Icons:** `node scripts/brand-icons.mjs` (in `web/`) draws the favicon, `app/icon.svg` (with a dark-mode fill), the 180px `app/apple-icon.png` that the iPhone home-screen shortcut shows, and the manifest's 192, 512, and maskable PNGs.
- **Not standalone:** the manifest uses `display: "browser"` and there is no Apple web-app meta tag. Standalone mode on iOS gives the home-screen app its own cookie jar and changes the Google sign-in redirect. Turning it on is a separate decision for Joe.

## Launch screen

The first frame of a cold load: the mark over the wordmark on the page color, with `joehub v0.NN` small at the bottom. It is server-rendered at the top of `<body>`, and a script in `<head>` sets the saved theme before first paint, so there is no flash. Once the app has hydrated and the first screen sets `data-ready`, it fades out over `--motion-base` and is removed. It waits at least 350ms from navigation start (no flash on fast loads) and at most 1s after hydration, and a CSS animation hides it at 4s even if JavaScript never runs (`web/lib/launch.mjs`). It never appears on client-side navigation, it is skipped when `/signin` shows an error, and it shows no account data.

## Cohesion checklist

Every screen PR, in light and dark, at 390 and 1280:

1. Colors come from the roles above: no hex values in screens, green only for gains, Tangerine never as text.
2. At most one brand-filled action per view. Other filled buttons are ink.
3. The header is the wordmark eyebrow, the title, and at most one text action in accent.
4. The number that matters comes first, and rows follow the one-row pattern in `FINANCE_DESIGN.md`.
5. Loading, empty, error-with-Retry, and offline states exist where they matter, and skeletons match the content's shape.
6. Motion uses the tokens and respects reduced motion.
7. Text passes AA and tap targets are at least 44px.
8. No control looks real when it does nothing.
