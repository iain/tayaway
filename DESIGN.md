---
name: Tayaway
description: A coordination layer for friend groups planning trips, and for couples and small groups sharing task lists.
colors:
  crt-amber: 'oklch(0.8 0.16 75)'
  crt-amber-strong: 'oklch(0.705 0.1487 75)'
  crt-amber-soft: 'oklch(0.88 0.1014 75)'
  crt-amber-deep: 'oklch(0.566 0.1193 75)'
  crt-amber-deep-hover: 'oklch(0.478 0.1008 75)'
  crt-amber-landmark: 'oklch(0.663 0.1399 75)'
  crt-amber-landmark-dark: 'oklch(0.84 0.1386 75)'
  attention-red: 'oklch(0.575 0.1862 12)'
  attention-red-bright: 'oklch(0.65 0.19 12)'
  attention-red-hover: 'oklch(0.505 0.171 12)'
  focus: 'oklch(0.65 0.19 12)'
  danger: 'oklch(0.505 0.1845 27)'
  danger-hover: 'oklch(0.445 0.164 27)'
  navigator-cyan: 'oklch(0.505 0.0862 195)'
  navigator-cyan-hover: 'oklch(0.445 0.0759 195)'
  navigator-cyan-dark: 'oklch(0.73 0.1163 195)'
  surface: '#ffffff'
  surface-page: 'oklch(0.969 0.0156 85)'
  surface-sunken: 'oklch(0.969 0.0156 85)'
  surface-action: 'oklch(0.995 0.004 75 / 0.6)'
  surface-urgent: 'oklch(0.972 0.0137 27)'
  surface-dark: 'oklch(0.272 0.0059 85)'
  surface-page-dark: 'oklch(0.213 0.0052 85)'
  ink: 'oklch(0.213 0.0052 85)'
  ink-muted: 'oklch(0.448 0.0078 85)'
  ink-faint: 'oklch(0.448 0.0078 85)'
  ink-placeholder: 'oklch(0.448 0.0078 85)'
  ink-dark: '#ffffff'
  ink-muted-dark: 'oklch(0.72 0.011 85)'
  ink-placeholder-dark: 'oklch(0.72 0.011 85)'
  nav-ink: '#000000'
  btn-secondary-fill: 'oklch(0.969 0.0156 85)'
  btn-secondary-ink: 'oklch(0.378 0.0072 85)'
  btn-inflow-fill: 'oklch(0.939 0.0425 195)'
  btn-inflow-ink: 'oklch(0.445 0.0759 195)'
  btn-outflow-fill: 'oklch(0.945 0.055 75)'
  btn-outflow-ink: 'oklch(0.408 0.0861 75)'
  state-success-fill: 'oklch(0.965 0.05 135)'
  state-success-ink: 'oklch(0.484 0.1414 135)'
  state-danger-fill: 'oklch(0.939 0.0307 27)'
  state-danger-ink: 'oklch(0.445 0.164 27)'
  state-danger-outline: 'oklch(0.505 0.1845 27)'
  state-warning-fill: 'oklch(0.94 0.09 98)'
  state-warning-ink: 'oklch(0.414 0.0856 98)'
  state-pending-fill: 'oklch(0.94 0.0338 50)'
  state-pending-ink: 'oklch(0.46 0.1216 50)'
  state-info-fill: 'oklch(0.939 0.0296 255)'
  state-info-ink: 'oklch(0.445 0.128 255)'
  state-neutral-fill: 'oklch(0.969 0.0156 85)'
  state-neutral-ink: 'oklch(0.448 0.0078 85)'
typography:
  page-title:
    fontFamily: 'Commissioner Variable, ui-sans-serif, system-ui, sans-serif'
    fontSize: '1.875rem'
    fontWeight: 700
    lineHeight: '2.25rem'
    letterSpacing: '-0.01em'
  page-title-sm:
    fontFamily: 'Commissioner Variable, ui-sans-serif, system-ui, sans-serif'
    fontSize: '1.5rem'
    fontWeight: 700
    lineHeight: '2rem'
    letterSpacing: '-0.01em'
  section-heading:
    fontFamily: 'Commissioner Variable, ui-sans-serif, system-ui, sans-serif'
    fontSize: '1.125rem'
    fontWeight: 600
    lineHeight: '1.75rem'
    letterSpacing: 'normal'
  body:
    fontFamily: 'Commissioner Variable, ui-sans-serif, system-ui, sans-serif'
    fontSize: '1rem'
    fontWeight: 400
    lineHeight: '1.5rem'
    letterSpacing: 'normal'
  label:
    fontFamily: 'Commissioner Variable, ui-sans-serif, system-ui, sans-serif'
    fontSize: '0.875rem'
    fontWeight: 500
    lineHeight: '1.5rem'
    letterSpacing: 'normal'
  meta:
    fontFamily: 'Commissioner Variable, ui-sans-serif, system-ui, sans-serif'
    fontSize: '0.875rem'
    fontWeight: 400
    lineHeight: '1.25rem'
    letterSpacing: 'normal'
  eyebrow:
    fontFamily: 'Commissioner Variable, ui-sans-serif, system-ui, sans-serif'
    fontSize: '0.75rem'
    fontWeight: 600
    lineHeight: '1rem'
    letterSpacing: '0.05em'
rounded:
  sm: '4px'
  md: '6px'
  lg: '8px'
  xl: '12px'
  2xl: '16px'
  full: '9999px'
spacing:
  card: '24px'
  section: '32px'
  heading: '16px'
components:
  button-primary:
    backgroundColor: '{colors.attention-red}'
    textColor: '{colors.ink-dark}'
    rounded: '{rounded.md}'
    padding: '8px 12px'
  button-primary-hover:
    backgroundColor: '{colors.attention-red-hover}'
  button-secondary:
    backgroundColor: '{colors.btn-secondary-fill}'
    textColor: '{colors.btn-secondary-ink}'
    rounded: '{rounded.md}'
    padding: '8px 12px'
  button-inflow:
    backgroundColor: '{colors.btn-inflow-fill}'
    textColor: '{colors.btn-inflow-ink}'
    rounded: '{rounded.md}'
    padding: '8px 12px'
  button-outflow:
    backgroundColor: '{colors.btn-outflow-fill}'
    textColor: '{colors.btn-outflow-ink}'
    rounded: '{rounded.md}'
    padding: '8px 12px'
  button-amber:
    backgroundColor: '{colors.crt-amber-deep}'
    textColor: '{colors.ink-dark}'
    rounded: '{rounded.md}'
    padding: '8px 12px'
  button-amber-hover:
    backgroundColor: '{colors.crt-amber-deep-hover}'
  button-danger:
    backgroundColor: '{colors.danger}'
    textColor: '{colors.ink-dark}'
    rounded: '{rounded.md}'
    padding: '8px 12px'
  button-danger-hover:
    backgroundColor: '{colors.danger-hover}'
  text-button:
    textColor: '{colors.navigator-cyan}'
  text-button-hover:
    textColor: '{colors.navigator-cyan-hover}'
  icon-button:
    textColor: '{colors.ink-muted}'
    rounded: '{rounded.sm}'
    padding: '4px'
  card:
    backgroundColor: '{colors.surface}'
    textColor: '{colors.ink}'
    rounded: '{rounded.lg}'
    padding: '{spacing.card}'
  card-action:
    backgroundColor: '{colors.surface-action}'
    textColor: '{colors.ink}'
    rounded: '{rounded.lg}'
    padding: '{spacing.card}'
  card-urgent:
    backgroundColor: '{colors.surface-urgent}'
    textColor: '{colors.ink}'
    rounded: '{rounded.lg}'
    padding: '{spacing.card}'
  input:
    backgroundColor: '{colors.surface-sunken}'
    textColor: '{colors.ink}'
    rounded: '{rounded.md}'
    padding: '6px 12px'
  badge:
    backgroundColor: '{colors.state-neutral-fill}'
    textColor: '{colors.state-neutral-ink}'
    rounded: '{rounded.full}'
    padding: '2px 8px'
  menu:
    backgroundColor: '{colors.surface}'
    textColor: '{colors.ink}'
    rounded: '{rounded.md}'
    padding: '4px 0'
    width: '224px'
  modal:
    backgroundColor: '{colors.surface}'
    textColor: '{colors.ink}'
    rounded: '{rounded.lg}'
    padding: '24px'
  nav-bar:
    backgroundColor: '{colors.crt-amber}'
    textColor: '{colors.nav-ink}'
    height: '64px'
  nav-item-active:
    backgroundColor: '{colors.crt-amber-strong}'
    textColor: '{colors.nav-ink}'
    rounded: '{rounded.md}'
    padding: '8px 12px'
---

# Design System: Tayaway

## Overview

**Creative North Star: "The Coordinator's Hand-off"**

Tayaway is the friend who hands the group exactly what they need, exactly when they need it. The interface is not a place to hang out; it is a place to settle a question, file an expense, or check whose turn it is — then leave. Every screen is a hand-off. Most of the surface stays calm and quiet so the actionable thing reads loudly: a soft paper field, a hairline ring, muted body text, and then a single warm-and-bright punctuation — the red button, the amber nav, the cyan link — that tells you what to do next.

The system is **Restrained** as a color strategy with a deliberate **bright-action exception**: 90%+ of any screen is hushed neutrals, and the remaining slice is intentionally vivid. Layout is flat at rest with thin rings and small ambient shadows; depth shows up only when something is acting (a hover, a modal, a pending pill). Typography is Commissioner Variable used at body size by default — small text is a deliberate choice, not a default. Light and dark mode are equal citizens, both designed for the same hand-off feel.

This system explicitly rejects engagement-driven social aesthetics (no likes, no comments, no activity feed visuals), enterprise/configuration-heavy chrome (no dense sidebars, no view-builder shells, no gradient-and-card SaaS templates), and the hero-metric / identical-card-grid clichés.

**Key Characteristics:**

- Restrained surface, bright-action punctuation
- Flat at rest, lifts only on interaction
- Commissioner Variable, body-size-by-default
- Light and dark mode equally first-class
- Mobile and desktop equally first-class

## Colors

A hushed field of warm paper with three saturated voices that earn their visibility: amber for orientation, red for attention, cyan for navigation. Color saturation is rare; when it appears, it means something.

The palette comes from the _spectral_ color scheme. `frontend/theme/spectral_palette.py` generates OKLCH ramps into `frontend/src/spectral-ramps.css` that replace Tailwind's own, so `amber-600` or `rose-500` here is spectral's, not the one in Tailwind's documentation. The accents share one lightness band, except amber, yellow and green, which are lighter, and every gray (`gray`, `stone`, `slate`, `zinc`, `neutral`) is the same warm hue. The values are in this file's frontmatter; the prose names tokens and ramp steps only.

### Primary

- **CRT Amber** (`signature`): The brand voice, and the sticky top nav: the same bright amber in light and dark, with black text. CRT Amber says "you are here, this app is real". It is intentionally CRT-glow loud, a screen you remember. The active nav item uses the stronger step, hover the softer one.
- **CRT Amber Landmark** (`amber-600` light / `amber-400` dark): The icon that announces a region, in `PageHeader` and `SectionHeading`.
- **CRT Amber Deep** (`amber-700`): The amber button on pages before sign-in, dark enough for white text.

### Secondary

- **Attention Red** (`primary`, `rose-600`): Primary buttons and switched-on toggles. The answer to "what should I click?". Used on ≤10% of any screen.
- **Attention Red Bright** (`rose-500`): The focus ring (`focus`), the unread dot, and checked checkboxes and radios.

### Tertiary

- **Navigator Cyan** (`cyan-700` light / `cyan-400` dark): Inline links and text buttons. Old-school HTML link energy, but warmer and more confident. Underlined by default in `TextButton`. Hovers one step further from the surface: `cyan-800` light, `cyan-300` dark.

### Neutral

Light and dark share one warm neutral hue: light mode reads as paper, dark mode as an amber-phosphor screen that is switched off. In code, light halves use `gray-*` and dark halves `stone-*`; the two ramps are identical.

- **Page surface** (`gray-100` light / `stone-900` dark): The background of the world.
- **Card surface** (white light / `stone-800` dark): Where content sits.
- **Sunken surface** (`gray-100` light / 5% white over the card in dark): Form-control fills: `FormInput`, `FormTextarea`, `FormSelect`, `CurrencyInput`, `LocationInput`. Equal to the page surface in light, slightly lifted in dark, so an input reads as a recessed field on the card without inventing a new neutral.
- **Ink** (`gray-900` light / white dark): Primary text.
- **Ink muted** (`gray-600` light / `stone-400` dark): Subtitles, secondary metadata, the secondary `TextButton`. Clears WCAG AA on every neutral surface.
- **Ink faint** and **Ink placeholder**: Helper text, and ghost text in form controls. Both have the same value as `ink-muted` today, since the next lighter step falls under 4.5:1 on the sunken fill. The names are kept apart in code so that they can diverge.

### Surface tints

The two off-neutral card surfaces, "calm with intent".

- **Urgent** (`bg-surface-urgent`: `red-50` light / 30% `red-950` dark): The `urgent` card variant. Pairs with a red ring; never used as a raw text background. Reserved for genuine alarms (overdue, broken sync, conflicting actions).
- **Action** (`bg-surface-action`: 60% `amber-50` light / 20% `amber-950` dark): The `action` card variant, "this needs your attention but isn't on fire". The light fill is close to white, so the 2px amber ring does the talking.

### Badge state tints

Each `AppBadge` variant pairs a soft tinted fill with a saturated ink, drawn from the `--color-state-*` token pairs so dark mode swaps automatically. All six are state-named, never color-named (see [the Badges State Rule](#badges-state-rule)):

| Variant | Light (fill / ink)          | Dark (fill / ink)               |
| ------- | --------------------------- | ------------------------------- |
| success | `green-200` / `green-800`   | `green-900` / `green-300`       |
| danger  | `red-100` / `red-800`       | 30% `red-900` / `red-400`       |
| warning | `yellow-200` / `yellow-900` | 30% `yellow-900` / `yellow-300` |
| pending | `orange-200` / `orange-800` | 30% `orange-900` / `orange-300` |
| info    | `blue-100` / `blue-800`     | 30% `blue-900` / `blue-400`     |
| neutral | `gray-100` / `gray-600`     | `stone-700` / `stone-300`       |

`state-danger-outline` (`red-700` light / `red-400` dark) is the error edge of form fields, the only state token that isn't half of a fill/ink pair. `AlertBox` uses the same pairs for messages inside a page.

### Named Rules

<a id="bright-action-rule"></a>
**The Bright-Action Rule.** Only buttons, focus rings, the nav bar, and pending-state indicators carry full saturation. Everything else — body, cards, headings, dividers — stays in neutrals. If two saturated elements appear in the same viewport, one of them is wrong.

<a id="two-hue-restraint"></a>
**The Two-Hue Restraint.** A single screen uses CRT Amber _or_ Attention Red at full strength, not both — the nav already carries amber, so the page-level action layer leans on red. Cyan is permitted alongside either, because it reads as a link rather than as an action.

<a id="no-decoration-rule"></a>
**The No-Decoration Rule.** Color never decorates. If a color is on screen, it carries meaning — orientation (amber), attention (red), link (cyan), or state (a badge or alert tint).

### Known gaps

Where the code falls short of these rules. Don't copy them; remove an entry when it's fixed.

- **Amber icons as row markers:** event and chore rows, `EventPage` and the notification settings carry small amber icons, which the Amber-Icon Rule reserves for landmarks.

## Typography

**Display / Body / Label Font:** Commissioner Variable (with `ui-sans-serif, system-ui, sans-serif` fallback).

**Character:** A single voice, sized for clarity, weighted for hierarchy. No display serif, no monospace numerics, no custom-fitted display face — Commissioner Variable carries everything because the system is about _information_, not _atmosphere_. The pairing is itself: Commissioner from page title to footnote, distinguished by weight and scale, not family.

**Spacing:** Commissioner is narrow, with tight word spaces. `style.css` widens the space to a quarter em everywhere except in monospace text, and `tracking-tight` is -0.01em instead of Tailwind's -0.025em.

### Hierarchy

Each tier ships as a single Tailwind utility (`text-{tier}`) that bundles size, line-height, weight, and letter-spacing. Reach for the utility rather than a raw `text-lg font-semibold` combo; much older code still uses plain `text-sm` and `text-base`.

- **Page title** (`text-page-title`, 700 / 30px / `tracking-tight`): The H1 in `PageHeader`. One per screen. A small variant (`text-page-title-sm`, 24px) exists for sub-pages.
- **Section heading** (`text-section-heading`, 600 / 18px): The `SectionHeading` H2 with a 20px CRT Amber Landmark icon to its left. Splits a page into named regions. Also the modal title.
- **Body** (`text-body`, 400 / 16px / line-height 1.5): The default. Anything a user needs to read at a glance is body size. Cap at 65–75ch where prose-like.
- **Label** (`text-label`, 500 / 14px / line-height 24px): Form labels, button text, primary metadata. The 14px tier is for _deliberate_ uses, not "small text".
- **Meta** (`text-meta`, 400 / 14px / line-height 20px): Captions, "last synced X ago", timestamps, helper text under inputs. The quietest tier; lives in `ink-faint` or `ink-muted`.
- **Eyebrow** (`text-eyebrow`, 600 / 12px / `tracking-wide` / `uppercase`): Small uppercase labels that announce a region inside a card or section — column titles, group labels in a TOC, "Tiers" / "Anchored to a verb" callouts. Bundles the uppercase transform; pair with `text-ink-faint` for the standard quiet voice. Reach for it instead of writing `text-xs font-semibold tracking-wide uppercase` inline.

### Named Rules

<a id="body-size-by-default-rule"></a>
**The Body-Size-By-Default Rule.** Primary content uses 16px. `text-sm` and `text-xs` are intentional choices for secondary metadata, never reflexive defaults. If the user has to squint to read it, it isn't body content; if it is body content, it isn't `text-sm`.

<a id="single-family-rule"></a>
**The Single-Family Rule.** Commissioner Variable for everything. No display face for marketing flourishes. No monospace for data — Commissioner has tabular figures (`font-feature: tnum`) when alignment matters.

## Layout

One centered column, mobile first. Content, nav and gallery share a 1280px container (`max-w-7xl`) with 16px side padding, 24px from `sm` and 32px from `lg`. There is no sidebar shell; hierarchy comes from sections stacked down the page.

**Breakpoints** are Tailwind's defaults, and most layouts change only once, at `sm`:

- **`sm` (640px):** Touch sizing ends (see [the Paint-Small-Hit-Big Rule](#paint-small-hit-big-rule)), form text drops from 16px to 14px, and `ActionMenu` turns from a bottom sheet into a dropdown.
- **`md` (768px):** The nav items move out of the hamburger panel into the bar.
- **`lg` (1024px):** The task sheet docks to the right instead of covering the screen, and controls that wait for hover (`IconButton` with `hoverReveal`) may hide.

**Rhythm.** Tailwind's 4px scale, with three named roles on top: `card` (24px) for padding inside cards and below the page header, `section` (32px) between named regions, and `heading` (16px) below a `SectionHeading`.

**Layers.** Menus sit at `z-10` or `z-20`, the docked task sheet at `z-30`, the nav at `z-40`, and popovers, toasts and the pending pill at `z-50`. Modals and bottom sheets are native `<dialog>` elements in the top layer, above all of them.

## Elevation & Depth

Flat at rest, lifts on interaction. The system uses a thin-ring + light-shadow vocabulary so most surfaces sit calmly on the page; depth is reserved for _acting_ surfaces — modals and menus lift, interactive cards add a hover ring, primary buttons carry a small shadow that makes them feel pressable, and active nav items push _down_ with an inset shadow rather than out. Dark mode uses an additional inset highlight on cards (`inset 0 1px 0 rgba(255,255,255,0.06)`) to keep edges legible against the dark page.

### Shadow Vocabulary

- **Hairline ring** (`ring-1 ring-ring-hairline`: 5% black light / 6% white dark): The default card edge. Almost invisible until you look for it.
- **Card shadow** (`shadow` — `0 1px 3px 0 rgb(0 0 0 / 0.1), 0 1px 2px -1px rgb(0 0 0 / 0.1)`): The default `BaseCard` lift. Just enough to separate from the page surface.
- **Dark card glow** (`0 2px 8px rgba(0,0,0,0.25), inset 0 1px 0 rgba(255,255,255,0.06)`): The dark-mode card. The inset highlight is a one-pixel light edge that simulates the top facet under ambient light.
- **Button shadow** (`shadow-sm` — `0 1px 2px 0 rgb(0 0 0 / 0.05)`): Every `AppButton` variant. Hairline lift; the button feels like a chip.
- **Inset active** (`inset 0 1px 2px rgba(0,0,0,0.15)` light / `0.35` dark): The active nav item. Pressed, not raised.
- **Modal shadow** (`shadow-xl` — `0 20px 25px -5px rgb(0 0 0 / 0.1), 0 8px 10px -6px rgb(0 0 0 / 0.1)`): Modals, bottom sheets, anchored popovers and the docked task sheet. Modals are loud about being modal.
- **Menu shadow** (`shadow-lg` — `0 10px 15px -3px rgb(0 0 0 / 0.1), 0 4px 6px -4px rgb(0 0 0 / 0.1)`): Dropdown menus, toasts and the pending pill: things that float for a moment.
- **Palette shadow** (`shadow-2xl` — `0 25px 50px -12px rgb(0 0 0 / 0.25)`): The command palette only, the highest thing on screen.
- **Hover ring on interactive cards** (`ring-2 ring-ring-hover`, a darkened hairline at ~18% opacity): A 2px hairline deepens around the card on hover. The ring _is_ the hover affordance — no scale, no shadow change. The colour is deliberately neutral rather than saturated rose so a hover-on-card and a focus-on-button never read as the same signal.

### Named Rules

<a id="calm-field-rule"></a>
**The Calm-Field Rule.** Static content is flat and ringed; saturated lift is reserved for things you can act on. If a card is glowing without being clickable, the glow is wrong.

<a id="press-dont-lift-rule"></a>
**The Press-Don't-Lift Rule.** Active states press in (inset shadow, brightness-95), they don't pop out. The exception is hover — hover gets a ring, never a translation.

## Shapes

Gently rounded rectangles, with full rounds for people and state. The radius says what kind of thing something is:

- **4px** (`rounded`; `rounded-sm` is Tailwind 4's name for the same radius): Icon buttons, checkboxes, keycaps.
- **6px** (`rounded-md`): Anything you operate: buttons, inputs, nav items, menus. Alerts too.
- **8px** (`rounded-lg`): Anything that contains: cards, modals, popovers, toasts.
- **12px** (`rounded-xl`): The command palette.
- **16px** (`rounded-t-2xl`): The top corners of a bottom sheet, whose bottom edge is the screen's.
- **Full** (`rounded-full`): Avatars, badges, toggles and pills.

Edges are 1px rings or outlines in translucent black or white, so they work on any surface under them. A 2px ring means something: a card variant, a hover, or focus. Icons are Heroicons, outline style by default.

## Components

### Buttons (`AppButton`)

- **Character:** Small, solid and pressable; the color says what kind of action it is.
- **Shape:** Rounded `6px` (`rounded-md`), `font-semibold`, `shadow-sm`, `transition-colors`. Three sizes: `sm` (`px-3 py-1.5 text-sm`), `md` (`px-3 py-2 text-sm`, default), `lg` (`px-6 py-4 text-lg`).
- **Primary** (Attention Red, white text): The single "do this" button on a screen, and besides Danger the only saturated button inside the authenticated shell.
- **Secondary** (`gray-100` light / `stone-700` dark, `btn-secondary-ink` text): The neutral button. Cancel, Back, "Got it" dismissals, secondary actions.
- **Inflow** (`cyan-100` light / 30% `cyan-900` dark, `cyan-800` / `cyan-300` text): A quiet chip-style button for "incoming / good news" row actions — most often "Mark as received" on settlement rows. Tinted background + saturated text mirrors the AppBadge pattern.
- **Outflow** (`amber-200` light / 50% `amber-900` dark, `amber-900` / `amber-200` text): The dual to inflow for "outgoing / needs attention" row actions — most often "Pay via QR" on settlement rows. Sits a step deeper than inflow because it lives on the amber-tinted `action` card variant; same visual role, different absolute weight.
- **Amber** (CRT Amber Deep, white text): Pre-auth surfaces only (Login, Auth Verify, Invite Accept) — the amber voice carries the brand on screens with no nav present. Much deeper than the nav's amber, so that white text clears WCAG AA. Don't use inside the authenticated shell, where the amber nav already carries that voice.
- **Danger** (`red-700`, white text): Destructive actions. Sits a step darker than Attention Red so "irreversible" and "do this" never read as the same button. Pairs with `confirm` flows.
- **Loading state:** Replaces the slot with an animated spinner (`animate-spin` on a 16px SVG) plus the `loadingLabel` prop. The button is disabled meanwhile. Its width follows the label, so keep `loadingLabel` about as long as the resting one.
- **Focus:** `focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus`. Attention Red ring on every button regardless of variant, served through the `--color-focus` token so the ring is one place to change.

### Text buttons (`TextButton`)

- **Shape:** Inline, no padding, `text-sm`, underlined by default for the primary variant.
- **Primary** (Navigator Cyan): The HTML-link energy, underlined.
- **Secondary** (`ink-muted`): Quiet inline action. No underline.
- **Danger** (`red-700` light / `red-400` dark): Inline destructive. Pairs with confirmation.
- **`inline`:** Set it when the button sits inside a sentence, so its hit area doesn't cover the lines around it.

### Icon buttons (`IconButton`)

- **Shape:** An icon in `ink-muted` with no fill, `rounded`. The `label` prop is required and becomes its screen-reader name.
- **Sizes:** `default` holds a 44px target on touch; `compact` drops it, for rows where the controls beside it are small too.
- **Variants:** `default` darkens to ink on hover, `danger` turns red.
- **`hoverReveal`:** Hides the button from `lg` up until its row is hovered or the button is focused. It always shows on touch.

### Cards (`BaseCard`)

- **Corner Style:** `rounded-lg` (8px).
- **Default:** `bg-surface`, `shadow` (light) / the dark card glow (dark), hairline ring.
- **Action variant:** `bg-surface-action` with `ring-2 ring-ring-action`. Reads as "this is for you to look at": payments to make, polls to answer, a roster to fill.
- **Urgent variant:** `bg-surface-urgent` with `ring-2 ring-ring-urgent`. Reserved for genuine alarms.
- **Self variant:** A translucent amber fill and 1px amber ring that mark your own card among others, on the members page.
- **Interactive:** Adds `hover:ring-2 hover:ring-ring-hover` (a neutral darkened hairline, deliberately not saturated), the system-wide `focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus`, plus `active:scale-[0.99]` and `active:brightness-95` (dark: `brightness-110`). Never wraps a non-actionable surface.
- **Internal Padding:** `p-card` (24px) when `padded` is true. Cards without `padded` are bare containers — typography and spacing come from inside.

### Inputs (`FormInput`)

- **Style:** `bg-surface-sunken`, `outline-1 -outline-offset-1 outline-line`, `rounded-md` (6px), `px-3 py-1.5`. The sunken fill and hairline outline both ride dual-mode tokens — no `dark:` color overrides. The field text stays at `text-base` (16px) on mobile so iOS Safari doesn't auto-zoom the page on focus, and tightens to `text-sm/6` on `sm:` and up — the one place the system uses a responsive font-size on purpose, which is why it doesn't ride a `text-*` token. Placeholder text uses `text-ink-placeholder` so it clears WCAG AA against the sunken fill in both modes.
- **Label:** Above the field, `text-label`, ink color.
- **Focus:** `focus:outline-2 focus:outline-offset-2 focus:outline-focus`. The Attention Red ring is the system-wide focus signal — same offset and width on buttons, cards, modals, inputs (see [the Unified-Focus Rule](#unified-focus-rule)).
- **Prefix:** Optional inline prefix slot (currency, URL scheme) sits inside the same outlined shell, separated visually by a `select-none` ink-muted span.
- **Error:** Pass an `error` string; the field swaps to `bg-state-danger-fill` with a 1px `outline-state-danger-outline` and an inline `ExclamationCircleIcon` (in `text-state-danger-ink`) at the right edge, sets `aria-invalid` + `aria-describedby`, and renders the message below in `text-state-danger-ink`. Focus is unchanged — the rose ring appears on top because error and focus are orthogonal (see [the Error-Orthogonal Rule](#error-orthogonal-rule)). `FormTextarea` and `FormSelect` use the same vocabulary.
- **Disabled:** `disabled:opacity-50` plus `disabled:cursor-not-allowed`.

### Badges (`AppBadge`)

- **Shape:** `rounded-full`, `text-xs font-medium`, `px-2 py-0.5` (xs) or `px-2.5 py-0.5` (sm).
- **Variants:** Six state-named variants (`success`, `danger`, `warning`, `pending`, `info`, `neutral`). Each pairs a soft tinted fill with a saturated ink, drawn from `--color-state-*` tokens so dark mode swaps automatically.
- <a id="badges-state-rule"></a>**Rule:** Badges carry state, not decoration. A badge without a meaning is a violation — the API enforces this by refusing color-name variants.

### Avatars (`AppAvatar`)

- **Shape:** `rounded-full`, `font-semibold`. Initials today; image upload isn't built yet and would slot into the same disk when it lands.
- **Variants:** `neutral` (default — soft rose tint with rose ink), `pending` (CRT-warm — amber tint with amber ink), `nav` (black ink on `nav-hover`, for the top nav).
- **Sizes:** `xs` (24px, inside ledger rows), `sm` (32px), `md` (40px, default), `lg` (48px).

### Modal (`BaseModal`)

- **Element:** Native `<dialog>` with `showModal()`. Backdrop is `bg-gray-500/85` (light) / `bg-stone-900/80` (dark).
- **Shape:** `rounded-lg`, `shadow-xl`, `ring-1 ring-line`, `p-4 sm:p-6`. Five widths (`sm` through `2xl`).
- **Motion:** 200ms `cubic-bezier(0.25, 1, 0.5, 1)` ease-out — fades + slides 8px up + scales from 0.98. Backdrop fades with the same curve. `@starting-style` and `allow-discrete` carry the entry transition under modern browsers; `prefers-reduced-motion` collapses to 0.01ms.
- **Close:** Top-right X button (`XMarkIcon`), keyboard `Escape`, backdrop click. Title uses `text-section-heading` with `mb-heading` underneath — same scale and spacing as a `SectionHeading`, so a modal opens "feeling like" a single page region.
- **Accessibility:** Native `<dialog>` + `showModal()` traps focus inside the modal, makes the page behind it inert, and routes `Escape` through a cancelable `cancel` event. `preventClose` blocks both the X button and the cancel route. The X button carries an `sr-only` "Close" label so screen readers announce its purpose. `aria-labelledby` on the dialog points at the title `<h3>` so screen readers announce the modal's name when it opens.

### Menus and popovers

- **Overflow menu (`ActionMenu`):** Three dots. From `sm` up a 224px dropdown (`rounded-md`, `shadow-lg`, 14px rows); below it a bottom sheet with 44px rows at 16px, a grab handle and a visible close button. Quiet lines such as "Added by Daisy" go under the actions, behind a faint divider. Destructive actions use `state-danger-ink`.
- **Anchored popover (`AnchoredPopover`):** 256px, `rounded-lg`, `shadow-xl`, a `line` border. For a short edit next to what it changes. It flips above its anchor when there's no room below, takes focus, and gives it back on close.
- **Command palette (`CommandPalette`):** `Cmd/Ctrl+K` or the magnifier in the nav. Navigation, actions and search in one list, over a lighter scrim than a modal's. The highlighted row is `amber-500` with black ink in both modes, and `amber-950` for its secondary text; the timezone field's options do the same.
- **Motion:** Dropdowns enter in 100ms and leave in 75ms, fading and scaling from 0.95. The bottom sheet slides up with the modal's curve and duration.

### Task sheet (`TaskSheet`)

- **Element:** The details of one task beside its list, addressed by URL (`?task=<id>`). Full screen up to `lg`; from there a 416px panel under the nav on the right, with a faint left border and `shadow-xl`.
- **Not a modal:** From `lg` the list stays usable next to it. Edits save as you go, and the header says so.

### Feedback

- **Toasts (`ToastNotification`):** A card with an icon, a sentence and at most one action, such as Undo (also `Cmd/Ctrl+Z`). Top right on desktop; at the bottom on a phone, within reach of a thumb. Its timer pauses while the pointer or focus is on it.
- **Alerts (`AlertBox`):** A message that belongs to a place in the page. Error, warning or success, in the state tints.
- **Pending pill:** Bottom center, Attention Red. Counts changes that are waiting, stuck or couldn't be saved, and opens the sync panel.
- **Staleness banner:** Above the nav in the warning tint, once the cache is a day old.
- **Storage notice (`StorageClosedNotice`):** Above the page in the danger tint, and in view while scrolling, once the app lost its storage. It has no close button, because only a reload brings the storage back. It says that changes can't be saved only when that is so.

### Top navigation (`AuthenticatedLayout`)

- **Style:** `sticky top-0 z-40`, `bg-nav` (the signature amber, identical in light and dark, with black text), `h-16` (64px), max-width `7xl` (1280px) with `px-4 sm:px-6 lg:px-8` padding.
- **Brand:** Workspace name as `text-xl font-bold`, truncating when space runs short. With multiple workspaces, a chevron opens a HeadlessUI Menu for switching. The name is the only element in the bar that yields width — the nav items and the right rail keep theirs.
- **Items:** Five primary nav items (Dashboard, Events, Tasks, Settle up, Members), `text-sm font-medium`, black. A workspace that doesn't use events or tasks hides theirs. Active item carries `bg-nav-active` plus an inset shadow (`inset 0 1px 2px rgba(0,0,0,0.15)`).
- **Right rail:** Stale-cache hint, connection badge ("Offline" pill on `bg-gray-900/40`), search, notification bell, profile avatar.
- **Search:** A magnifier that opens the command palette, in the bar at every breakpoint — the palette's `Cmd/Ctrl+K` is unreachable on touch, so the icon is the only way in there. From `lg` up it carries a `kbd` keycap hinting the shortcut, edged in `border-nav-line`. The button advertises the binding to assistive tech with `aria-keyshortcuts`.
- **Mobile:** HeadlessUI `Disclosure` collapses to a hamburger, with search sitting beside it in the bar; the expanded panel mirrors desktop nav.

Theme is deliberately _not_ in this bar. It's a set-once preference and lives in `Settings → Appearance` (light / dark / automatic), with a `Switch to …` command in the palette that cycles all three states.

### Page header (`PageHeader`)

- **Shape:** `text-page-title` ink (`text-page-title-sm` on the `size="sm"` variant), with an optional 28px CRT Amber Landmark icon to the left of the title. Subtitle slot renders in `text-meta` ink-muted.
- **Icon:** The page-scale expression of the amber-landmark signature — same vocabulary as `SectionHeading`, one tier larger. One icon per page; the page is itself a region.

### Section heading (`SectionHeading`)

- **Shape:** `text-section-heading` ink, `mb-heading` margin, with a 20px CRT Amber Landmark icon to the left of the title.
- **Right slot:** Optional action slot — typically a `TextButton` ("View all", "Edit") or a count.
- **Rule:** The section-scale amber landmark. Every region of every page is announced this way.

### Ledger amounts (`LedgerAmount`)

- **Shape:** Tabular figures that never wrap, with the currency symbol in `ink-faint`, so the number is what you read. Formatted by `Intl` for the active locale.
- **Direction:** An optional `+` in the inflow ink or `−` in the outflow ink, matching the soft buttons.
- **Rule:** Use the sign only when nothing else gives the direction. "Owes −€15" says it twice; next to a verb the amount stays neutral.

### Definition rows (`DefinitionRow`)

- **Shape:** A 14px muted label above its value. When it can be edited, the whole value is the button, with a small pencil at the end, and the editor opens in its place.

### Time anchors (`TimeAnchor`)

- **Shape:** A native `<time datetime="…">` wrapped in a span that prepends an optional verb slot. The verb sets context ("Sent", "Last synced", "Daisy paid", "Expires"); the component appends the compact relative time.
- **Compact unit voice:** `m` (under an hour), `h` (under a day), `d` (under a week), `w` (under four weeks). Anything older falls back to a short absolute date. Past renders as `"3h ago"`, future as `"in 3h"`, anything within the last minute as `"just now"`. Long forms ("three hours ago") are a violation.
- **Live ticking:** Driven by `useRelativeTime`, which reads from the shared `useMinuteTicker`, so an "8m ago" row becomes "9m ago" without a refresh and every TimeAnchor on a page agrees on what "now" means.
- **Rule:** Pick the verb in the right tense — `<TimeAnchor>Expired</TimeAnchor>` for past, `<TimeAnchor>Expires</TimeAnchor>` for future. The primitive doesn't try to be clever; the consumer chose the verb.
- **Not for local times:** A time that belongs to a place, such as a chore at 18:00 at the event, uses `WallClockTime`, which shows the event's zone and gives the viewer's own time in a tooltip.

### Empty states (`EmptyState`)

- **Shape:** Centered `py-12`, `mx-auto` Heroicons icon at 48px in `text-amber-500` (light) / `text-amber-400` (dark), `text-sm font-semibold` heading, `text-base` `ink-muted` description, slot for an action button below.
- **Voice:** One sentence of context, one sentence of "what you can do next". No illustrations, no marketing copy, no fine print.

### Named Rules

<a id="quiet-surface-rule"></a>
**The Quiet-Surface Rule.** Cards, inputs, modals, and section bodies stay in neutrals. Saturation belongs to actions and states — buttons, focus rings, badges, the nav. A card that is "themed" with a brand color is a violation unless it is the `action` or `urgent` variant.

<a id="one-action-rule"></a>
**The One-Action Rule.** Each card or modal carries at most one Primary button. Secondary actions are TextButtons or the secondary button variant. If you need two primaries, you are showing two screens.

<a id="list-row-rule"></a>
**The List-Row Rule.** Repeated row actions in a list are _not_ Primary, even when they're the row's main button. A column of five Attention Red buttons stacked down the page breaks the principle that saturation is rare and meaningful. Row actions use `secondary`, `inflow`, or `outflow` instead. Reserve Primary for one page-level CTA at most.

<a id="dual-coding-rule"></a>
**The Dual-Coding Rule.** Where rows convey directional meaning (incoming vs outgoing, gain vs spend), pair `inflow` with `outflow` so the button colors echo the row's other signals (card variant, amount text). The two soft variants exist as a dual; if you use one, you usually want the other on its counterpart row.

<a id="amber-icon-rule"></a>
**The Amber-Icon Rule.** Amber landmark icons announce regions, not destinations — they live in `PageHeader` (`size-7`), `SectionHeading` (`size-5`), and `EmptyState` (`size-12`), and nowhere else. They never appear on modal titles, card-internal headings, button glyphs, or anywhere inside card chrome. `EmptyState`'s icon is exempt from "no amber inside a card" because its job is precisely to announce the empty region the card contains. This is one of the system's three signature moves, alongside the ledger amount and the time anchor.

## Do's and Don'ts

### Do:

- **Do** keep ≥90% of any screen in neutrals. The bright voices (CRT Amber, Attention Red, Navigator Cyan) earn their saturation by being rare.
- **Do** put `focus-visible:outline-focus` on every interactive element. The Attention Red ring is the system-wide focus signal — one token, one place to change.
- **Do** use Commissioner Variable at 16px for primary content. Reach for `text-sm` / `text-xs` only for secondary metadata that the user does not need to read first.
- **Do** lead each screen region with a `SectionHeading` — `text-section-heading` plus a CRT Amber Landmark icon. This is the only mandatory color use in the body of a page.
- **Do** design dark mode at the same time as light mode. Both are first-class. Both use the same warm neutrals from opposite ends of the ramp; a new token picks a step for each.
- **Do** respect `prefers-reduced-motion`. The modal already collapses its 200ms entrance to 0.01ms; new motion must do the same.
- **Do** show what matters now. Surface the active event phase (voting, chores, expenses) as the dominant UI of any screen rooted in an event.
- **Do** announce state with icon + text + color, not color alone.

### Don't:

- **Don't** add likes, hearts, comments, activity feeds, post-style entries, follower counts, or any other engagement-loop pattern. Tayaway has nothing to sell users.
- **Don't** ship configuration-heavy chrome — no "configure your view", no view-builder, no settings the user shouldn't have to think about. The right view is the only view.
- **Don't** use the SaaS template aesthetic: no gradient hero, no sidebar shell, no identical card grids, no hero-metric template, no marketing-style feature cards.
- **Don't** use side-stripe borders (a colored `border-left: 4px` accent on a list item or callout). This is the system's strongest absolute ban.
- **Don't** use gradient text (`background-clip: text` over a gradient). Solid color, weight, and scale carry hierarchy.
- **Don't** use glassmorphism or backdrop-blur as decoration. The scrim behind a modal is a plain translucent gray.
- **Don't** layer cards inside cards. Nested cards are always a structural mistake — split the page, or remove a layer.
- **Don't** reach for a modal first. Inline expansion, progressive disclosure, and dedicated routes beat modals for most state. Modals are for blocking confirms (delete, sign out) and short focused entry (new event).
- **Don't** put two saturated colors at full strength in the same viewport. CRT Amber on the nav is already there; the page action layer carries Attention Red, not also Amber.
- **Don't** size primary content at `text-sm`. If it matters, it's 16px.
- **Don't** decorate. If a color, icon, or shadow is on screen, it carries meaning. Decoration for decoration's sake violates the Quiet-Surface Rule.
- **Don't** add fine print, "learn more" links to nowhere, marketing-tone microcopy, or hedge language. Components say what they mean.
- **Don't** use bouncy or elastic motion. Ease-out only — the modal's `cubic-bezier(0.25, 1, 0.5, 1)` is the canonical curve.
- **Don't** animate CSS layout properties. Transform and opacity only, with `will-change` reserved for known-hot interactions.

### The Birthday Exception

<a id="birthday-exception"></a>
Tayaway's birthday moments are a **sanctioned joy zone** — a birthday is a genuine moment, and the system's own principle is that _delight is saved for moments, not pages_ (see the product register). The zone is scoped to three surfaces and no others: **`TodayBirthdays.vue`** (the "it's today" greeting), **`BirthdayCountdownCard.vue`** (the upcoming-birthday countdown — deliberately the calmest of the three: a plain avatar, a muted status line, and one amber countdown), and the birthday indicator in **`MembersPage.vue`**. Inside these, the following are **permitted**, overriding the matching bans above:

- **Gradient text** (`background-clip: text` over a gradient) on the `TodayBirthdays` greeting — overrides "Don't use gradient text".
- **Off-palette color** (pink, violet, blue alongside amber) in the celebratory gradients and the countdown progress bar — overrides the Two-Hue Restraint and the No-Decoration Rule.
- **Celebratory motion** — `TodayBirthdays`' animated gradient background, the countdown bar's sheen, and `MembersPage`'s floating cakes and bouncing-cake avatar — overrides both "Don't decorate" and "Don't use bouncy or elastic motion".

**The guardrails that still apply inside the exception** (a joy zone, not a free-for-all):

- **Reduced motion is non-negotiable.** Every decorative animation collapses under `prefers-reduced-motion`, and the informational countdown keeps ticking without motion. This is the one rule the exception does _not_ relax.
- **The reduced-motion / static state must clear contrast.** When an animated gradient falls back to a solid color, that solid must hit WCAG AA (≥4.5:1 body / ≥3:1 large) — the fun is in the motion, not in unreadable text.
- **Meaning never lives in the decoration.** The per-second ticking is `aria-hidden`; screen readers get a calm "Tomorrow" / weekday label. Color is never the sole carrier of state here either.
- **It does not spread.** This exception is scoped to the three named surfaces. Gradient text, off-palette celebration, or bouncy motion anywhere else in the app is still a violation. If a fourth birthday surface appears, add it here by name.

## Interaction States

A unified vocabulary across every interactive primitive: one focus signal, a named hover behavior per element type, one active gesture. State variation is principled, not per-component.

### Focus

<a id="unified-focus-rule"></a>
**The Unified-Focus Rule.** Every interactive primitive uses `focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus` — the Attention Red ring served from `--color-focus`, sitting 2px outside the element's edge. Buttons, text buttons, icon buttons, form inputs, textareas, selects, checkboxes, radios, toggles, and interactive cards all share this exact signal. One token, one offset, one place to change.

The one exception: **top-nav items** swap the rose token for the nav's black (`focus-visible:outline-nav-text`) because Attention Red disappears against the amber bar. The offset and width stay the same.

Form inputs in error state behave the same as healthy inputs on focus — the rose ring still appears, because the error signal lives in the field's interior (see [the Error-Orthogonal Rule](#error-orthogonal-rule)) rather than competing for the outline.

### Hover

Hover shifts color by one step and never moves the element. The technique varies by element type:

- **Soft-tint buttons** (secondary, inflow, outflow): deepen one step in their own tint (`bg-btn-{variant}-fill` → `bg-btn-{variant}-fill-hover`). The shift is intentionally small — these buttons live in lists where many appear at once.
- **Text and icon buttons**: shift the ink toward higher contrast (`cyan-700` → `cyan-800`, `ink-muted` → `ink`). No fill change.
- **Amber button**: darkens (`amber-700` → `amber-800`), toward higher contrast with its white ink.
- **Primary and danger buttons**: darken (`rose-600` → `rose-700`, `red-700` → `red-800`), toward higher contrast with their white ink.
- **Interactive cards**: swap the 1px hairline for a 2px `ring-ring-hover`, a darkened hairline at 18% opacity. Neutral, not saturated, so a card hover and a button focus never read as the same signal. No scale, no shadow change.
- **Top-nav items**: shift the background to `bg-nav-hover` (one step lighter, under black ink). Active items don't hover — they're already pressed in.

<a id="hover-contrast-rule"></a>
**The Hover-Contrast Rule.** Hover moves one step toward higher contrast against the element's own ink. The direction (lighten or darken) is whichever way widens the gap.

### Active

See [the Press-Don't-Lift Rule](#press-dont-lift-rule). Active states press in (`active:scale-[0.99]` + `active:brightness-95` light / `brightness-110` dark on cards; inset shadow on nav). They never translate or pop out.

### Hit areas

On touch-sized screens, `AppButton`, `IconButton` and the rows of a bottom sheet are at least 44px tall; from `sm` up, padding decides.

Small controls carry a hit area larger than their paint. The technique is a transparent pseudo-element that bleeds past the visible edge — `after:absolute after:-inset-2 after:content-['']` on a `relative` element — so a 16–28px glyph answers to a ~40px touch without the layout growing around it. Used by the navbar workspace switcher, the event switcher, `TextButton` (vertically, unless it is `inline` in a run of text) and the radio rows in `FormRadioGroup`.

<a id="paint-small-hit-big-rule"></a>
**The Paint-Small-Hit-Big Rule.** A control's visual weight and its tap target are separate decisions. Quiet chrome stays visually quiet; nothing goes below ~40px of hit area. Reach for the pseudo-element bleed rather than padding the element until the layout shifts around it.

### Error

Error is a persistent state of a form field — not an interaction state. It lives in different visual channels from focus so that the two can coexist without collapsing into "another red ring".

- **Fill** — the field swaps `bg-surface-sunken` for `bg-state-danger-fill` (a soft red tint). The whole interior signals "broken".
- **Outline** — the `outline-line` 1px hairline becomes a 1px `outline-state-danger-outline`. Same width as the resting healthy outline, just red.
- **Icon** — an inline `ExclamationCircleIcon` in `text-state-danger-ink` sits at the field's right edge (top-right on textarea, left of the chevron on select). This carries the state when color alone isn't enough (WCAG 1.4.1).
- **Message** — the `text-state-danger-ink` line of text below the field, wired to the input through `aria-describedby` and `aria-invalid="true"`.

On focus, the error field gets the system-wide rose 2px outset focus ring on top of all of the above. The fill and icon stay; the outline shape changes from "thin red edge" to "outset rose ring". The user sees a tinted, iconned, focused-and-erroring field — every channel is legible.

<a id="error-orthogonal-rule"></a>
**The Error-Orthogonal Rule.** Error and focus live in different channels. Focus owns the outline; error owns the fill, the icon, and the resting-edge color. They never use the same channel to compete for the user's attention. A field that is tinted and carries an icon is broken regardless of focus; a field with no tint and no icon is fine regardless of focus.

## Using the System in Code

The design system lives in four places: `frontend/src/spectral-ramps.css` (the generated color ramps), `frontend/src/style.css` (the Tailwind `@theme` tokens), `frontend/src/components/common/` and `frontend/src/components/form/` (the primitives), and `/design` (the gallery, with the primitives in their states, light and dark).

### Semantic tokens

`style.css` defines tokens that automatically swap in dark mode, so components don't need to carry `dark:` variants for color. Reach for these before raw Tailwind colors:

| Use                                | Token                                                                           |
| ---------------------------------- | ------------------------------------------------------------------------------- |
| Page background                    | `bg-surface-page`                                                               |
| Card / dialog surface              | `bg-surface`                                                                    |
| Sunken fill (form controls)        | `bg-surface-sunken`                                                             |
| Action card variant                | `bg-surface-action` + `ring-ring-action`                                        |
| Urgent card variant                | `bg-surface-urgent` + `ring-ring-urgent`                                        |
| Body text                          | `text-ink`                                                                      |
| Muted text (subtitles, meta)       | `text-ink-muted`                                                                |
| Faint text (helper, "last synced") | `text-ink-faint`                                                                |
| Placeholder text (form controls)   | `text-ink-placeholder`                                                          |
| Hairline edge / outline            | `outline-line` / `border-line` / `ring-ring-hairline`                           |
| Faint internal divider             | `border-line-faint` / `divide-line-faint`                                       |
| Top-nav surfaces                   | `bg-nav` / `bg-nav-active` / `bg-nav-hover` / `text-nav-text`                   |
| Hairline edge on the nav bar       | `border-nav-line`                                                               |
| Focus indicator (system-wide)      | `focus-visible:outline-focus`                                                   |
| Form-control error outline         | `outline-state-danger-outline`                                                  |
| Badge / state tints                | `bg-state-{success,danger,warning,pending,info,neutral}-fill` + matching `-ink` |
| Soft button surfaces               | `bg-btn-{secondary,inflow,outflow}-fill` (+`-fill-hover`, `-ink`)               |
| Avatar variants                    | `bg-avatar-{default,pending}-fill` + matching `-ink`                            |
| Solid action buttons               | `bg-primary` / `bg-danger` (+`-hover`, `-ink`)                                  |
| Typography ramp                    | `text-{page-title,page-title-sm,section-heading,body,label,meta,eyebrow}`       |
| Spacing roles                      | `p-card` / `m-card` (24px), `mt-section` (32px), `mb-heading` (16px)            |

Saturated brand voices (`rose-`, `cyan-`, `amber-`) stay as Tailwind utilities where no token covers them, with a `dark:` step of their own — they carry meaning and shouldn't bleed into anonymous tokens.

### Rules for code

**Use the primitive, not the raw element.** `<AppButton>` over `<button>`, `<TextButton>` over `<a>`-styled-as-button, `<BaseCard>` over a hand-styled `<div>`. If the primitive doesn't fit, change the primitive — don't fork the styling inline.

**Color comes from tokens, not hex.** No `#` literals in components. A new shade is a token in `style.css` that points at a ramp step. To change a ramp, edit the seeds in `frontend/theme/spectral_palette.py` and run it. The `--color-*` namespace is the contract.

**No `dark:` for color.** Surfaces, ink, and lines switch via tokens. `dark:` is reserved for the brand voices above and for genuinely dark-mode-only properties (e.g. the inset highlight on cards). If you find yourself writing `bg-X dark:bg-Y`, the right move is a token.

**Spacing comes from the Tailwind scale.** No arbitrary `p-[13px]`. The 4-px scale is the system; if a value needs to land off-grid, the surrounding layout is wrong. Three semantic roles are tokenised on top of that scale: `p-card` / `m-card` (24px) for card-and-page-header padding, `mt-section` (32px) for the gap between named regions on a page, and `mb-heading` (16px) for the gap below a `SectionHeading`. Reach for the role token where it fits so the value lives in one place.

**Add to the gallery when you add a primitive.** Anything in `components/common` or `components/form` should appear in `/design`. The gallery is the screenshot baseline — primitives missing from it have no regression coverage.

**Visual regression: `mise run e2e -- design-system`.** Diffs the gallery against `e2e/tests/design-system.spec.ts-snapshots/`, which holds the Linux-rendered baseline used by CI. After an intentional design change, refresh the baseline with `mise run e2e:snapshots:update` — the task dispatches a GitHub workflow that re-renders on Linux and pushes the updated images back to your branch, so the committed baseline stays platform-stable. Running `--update-snapshots` locally on macOS produces a darwin-suffixed image which is gitignored by design.
