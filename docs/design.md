# Fablet — Design System (Public / Non-Auth Surface)

How the marketing pages are built, in enough detail to reproduce them exactly.
Auth screens (`/signin`, `/signup`, `/forgot-password`, `/auth/*`) are a separate
split-screen system and are **out of scope** here.

Source of truth: `apps/web/src/index.css` (tokens + component classes),
`apps/web/src/components/layout.jsx` (page primitives),
`apps/web/src/components/home/ui.jsx` (marketing primitives).

---

## 1. The idea in one paragraph

Warm paper, warm ink, one cold accent. The page reads like a printed editorial:
hairline rules instead of shadows, generous white space, oversized sentence-case
headlines that end in a full stop, mono micro-labels for metadata, and flat
colour bands that alternate paper → paper-2 → paper-3 → near-black → periwinkle.
Motion is a single restrained entrance per element (rise + fade) plus two
marquee tickers. Nothing bounces, nothing glows, nothing is rounded to a blob
except pill controls.

---

## 2. Colour

Defined in `@theme`, all OKLCH. Never hardcode hex in components — except the
`#f8f6f1` boot canvas in `index.html` and the `#f9f7f3` fallback in
`PageBackground`.

### Paper (canvas)

| Token | Value | Use |
| --- | --- | --- |
| `paper` | `oklch(0.976 0.007 85)` ≈ `#f9f7f3` | default page canvas, `body` |
| `paper-2` | `oklch(0.955 0.010 85)` | raised cards, footer, code blocks, CTA panels |
| `paper-3` | `oklch(0.930 0.012 85)` | third band (Reviews), loader track |

### Ink (text)

| Token | Value | Role |
| --- | --- | --- |
| `ink-950` | `oklch(0.20 0.012 60)` | headlines, primary text |
| `ink-900` | `oklch(0.26 0.012 60)` | body default (`body`) |
| `ink-800` | `oklch(0.33 0.012 60)` | strong secondary, quotes |
| `ink-700` | `oklch(0.40 0.011 60)` | body copy in prose/cards |
| `ink-600` | `oklch(0.47 0.011 60)` | lede, supporting copy, nav links |
| `ink-500` | `oklch(0.55 0.010 60)` | eyebrow, metadata |
| `ink-400` | `oklch(0.63 0.009 60)` | placeholder, decorations, faintest meta |

### Lines

| Token | Value | Use |
| --- | --- | --- |
| `line` | `oklch(0.885 0.010 85)` | every 1px hairline on paper |
| `line-2` | `oklch(0.825 0.013 85)` | stronger borders: ghost buttons, inputs, hover |

### Accent — periwinkle `#6367FF`

| Token | Value | Use |
| --- | --- | --- |
| `accent` | `oklch(0.598 0.22 276)` | full-bleed band, diamonds, fill states |
| `accent-ink` | `oklch(0.47 0.2 276)` | text-safe accent, scroll bar, focus outline, numerals |
| `accent-soft` | `oklch(0.952 0.035 276)` | selection, chips, offer band fill, numeral shadow |

### Rules

- Accent is **cold**, paper is **warm**. This contrast is the whole identity — never
  introduce a second hue. Errors are the only exception: `text-red-700`.
- On dark bands (`bg-ink-950 text-paper`), subordinate text is `text-paper/60`–
  `text-paper/75`, and hairlines are `border-paper/10` (occasionally `/15`–`/30`).
- **No box-shadows anywhere.** Depth comes from bands, hairlines and fills. The one
  exception is the field focus ring: `0 0 0 3px var(--color-accent-soft)`.
- **No gradients** except the blueprint grid backdrops (`.grid-backdrop`,
  `.grid-backdrop-light`) and the dashed ticker separators.
- `::selection` = `accent-soft` background on `accent-ink` text.

---

## 3. Typography

Two families, loaded locally via Fontsource:

- **Poppins** — 400/500/600/700 plus italics. Everything by default.
- **JetBrains Mono Variable** — `font-mono`. Only for micro-labels, numerals,
  prices, code, and status lines. Always uppercase + tracked when it is a label.

CSS vars: `--font-display`, `--font-sans` (both Poppins), `--font-mono`.

### Fluid scale (`--text-step-*`)

| Token | Clamp | Typical use |
| --- | --- | --- |
| `step--1` | `0.78 → 0.83rem` | meta, nav, small body, buttons |
| `step-0` | `1.04 → 1.12rem` | body (also `body` default) |
| `step-1` | `1.25 → 1.5rem` | lede, card titles, FAQ questions |
| `step-2` | `1.6 → 2.15rem` | card/section sub-headings, `h3` |
| `step-3` | `2.1 → 3.1rem` | CTA panel headings |
| `step-4` | `2.7 → 4.6rem` | section `h2` |
| `step-5` | `3.4 → 7rem` | page `h1` (PageHero) |
| `step-6` | `4.2 → 10.5rem` | footer wordmark |

Band headlines outside the scale use explicit clamps:
`text-[clamp(2rem,4.2vw,3.6rem)]` for standard bands,
`clamp(2.2rem,4.6vw,4.2rem)` for the flagship statement, and
`clamp(2.1rem,6vw,5.4rem)` for the closing CTA.

### Rules

- Body: `line-height: 1.6`, `letter-spacing: normal`, `body` is `step-0`.
- `.display` = Poppins 500, `-0.025em`, `line-height: 1.1`, `text-wrap: balance`.
  Used on every headline. Do not add `font-bold` to it.
- **Hero exception:** the home hero uses Poppins 700 with `leading-[0.95]` and
  `tracking-[-0.03em]` — a heavier, tighter editorial cut. Keep that only on `/`.
- `.eyebrow` = mono, `0.68rem`, uppercase, `tracking-[0.2em]`, `text-ink-500`.
  The marketing `Micro` primitive uses `tracking-[0.08em]` instead. Both exist;
  use `eyebrow` for page/section labels and `Micro` inside home bands.
- Micro-labels under cards: `font-mono text-[0.62rem] uppercase tracking-[0.08em]
  text-ink-500`.
- Headlines are **sentence case and end with a period**: "Questions, answered.",
  "One writes. One signs off.", "AI drafts. Instructors decide. You learn."
  No title case, no exclamation marks.
- Measures: headline `max-w-[14ch]`–`max-w-[24ch]`, lede `max-w-[54ch]`,
  body `max-w-[56ch]`–`max-w-[68ch]`. Always cap the measure.
- Numerals that line up (prices, counters) get `.tabular`.

---

## 4. Space, layout, radius

### Container

```jsx
<div className="mx-auto w-full max-w-[1240px] px-5 sm:px-7 lg:px-8">
```

Navbar uses the same `1240px` cap with `px-6 sm:px-8` and `h-[70px]`.
Anything nested inside `Section` must pass `className="px-0"` to `Container`
or the gutter doubles.

### Vertical rhythm

- `Section`: `py-20 sm:py-28`, with `border-t border-line` by default
  (`rule={false}` to drop the rule when two sections share a band).
- Home bands that manage their own padding: `py-16 sm:py-24`.
- `PageHero`: `pt-36 sm:pt-44 pb-16` — it must clear the fixed 70px navbar.
- Heading → content: `mt-12` to `mt-16`. Never less than `mt-10` after a
  `SectionHeading`.
- Two-column splits: `gap-12 lg:gap-20`.
- Card grids: `gap-4` (tight, bento feel), `gap-10` for text columns.
- Column ratios actually used: `0.7/1.3`, `0.8/1.2`, `0.85/1.15`, `0.9/1.1`,
  `1.05/0.95`. Always `minmax(0,Xfr)` so long words cannot blow out the grid.
- `scroll-margin-top: 6.5rem` on every `[id]` so anchors clear the navbar.

### Radius discipline

| Surface | Radius |
| --- | --- |
| Buttons, pills, avatars (reviews), loader bar | `rounded-full` |
| Cards, offer panel, bento grid | `rounded-[15px]` |
| Inputs (`--field`), coupon box | `rounded-[12px]` |
| Team portrait, markdown / code blocks | `rounded-[3px]` / `rounded-[2px]` |

Small type surfaces stay nearly square. Only *card-shaped* things get 15px.
Never mix a 15px card with an 8px inner element — inner radii step down to
12px or 3px, or go fully round.

---

## 5. Components

### 5.1 Page shell

Every marketing page is:

```jsx
<>
  <PageBackground />   {/* fixed colour layer, driven by sections' data-bg */}
  <ScrollProgress />   {/* 2px accent-ink bar, top of viewport */}
  <Navbar />
  <main>…</main>
  <Footer />
</>
```

`MarketingLayout` in `App.jsx` supplies this. Signed-in users are redirected to
their console, so public pages never render for a logged-in session.

### 5.2 Navbar

- Fixed, 72px pane, transparent at `scrollY === 0`.
- Past 8px: `border-b border-line bg-paper/85 backdrop-blur-md`.
- Scrolling down past 220px hides it (`-translate-y-full`); scrolling up reveals.
  Mobile menu open pins it visible.
- Links: `text-step--1`, `ink-600` → `ink-950` on hover, current page `ink-950`.
- Right cluster: text "Sign in" + `btn btn-primary h-10` "Get started →".
- Mobile: 44px round button with `border-line-2`, menu animates height
  (`motion`, 0.28s `[0.16, 1, 0.3, 1]`), rows `border-b border-line py-4
  text-step-1`.

### 5.3 PageHero

```jsx
<PageHero eyebrow="About" title="A self-orchestrating network of AI agents." lede="…" />
```

- Eyebrow → `h1 display text-step-5 max-w-[16ch]` (`mt-6`) → lede
  `text-step-1 leading-[1.5] text-ink-600 max-w-[54ch] mt-7`.
- Title animates with `SplitHeading immediate` (line masks), eyebrow and lede
  with `Reveal` (delays `0 → 0.05 → 0.15`).
- No image, no button, no background band. The hero is type on paper only.

### 5.4 SectionHeading

`eyebrow` → `h2 display text-step-4 max-w-[20ch] mt-5` → lede
`text-step-0 text-ink-600 max-w-[56ch] mt-6`.

Bands that skip `SectionHeading` use the **two-zone header** instead:
headline left, `Micro` metadata right, bottom-aligned:

```jsx
<div className="flex flex-wrap items-end justify-between gap-4">
  <h2 className="display text-[clamp(2rem,4.2vw,3.6rem)] leading-[1.02] tracking-[-0.02em] text-ink-950">
    What it costs.
  </h2>
  <Micro className="text-ink-500">Paid in USDT on TRX</Micro>
</div>
```

### 5.5 Buttons

`.btn` base: `h-12 rounded-full px-7 text-step--1 font-medium`, inline-flex,
gap-2, `overflow-hidden isolate`. A `::before` layer sweeps in from the left
over 450ms `cubic-bezier(0.4,0,0.1,1)`; `:active` drops 1px; `:disabled` fades
to 0.5 and kills the sweep.

| Class | Rest | Sweep fill |
| --- | --- | --- |
| `btn-primary` | `bg-ink-950 text-paper` | `accent-ink` |
| `btn-accent` | `bg-accent text-paper` | `ink-950` |
| `btn-ghost` | `border border-line-2 text-ink-800` | `ink-950` (+ border → ink-950, text → paper) |
| `btn-quiet` | `px-3 text-ink-600` | `accent-soft` |

Always pair with an arrow from Phosphor (`ArrowRight size={15|16} weight="bold"`)
inside content sections. Navbar's "Get started" uses the same arrow at 15.

### 5.6 Pills (home bands)

`components/home/ui.jsx`. Same shape as `.btn` (h-12, rounded-full, px-7, sweep)
but the label is mono, not Poppins:

```jsx
<Pill tone="dark|accent|light|outline|outlineLight" onClick={…}>
  Create a free account <ArrowIcon />
</Pill>
```

`font-mono text-[0.68rem] uppercase tracking-[0.08em]`, gap-2.5. Tones map
rest/fill states onto ink, accent, paper and outline pairs. `Pill` is for
marketing bands; `btn btn-*` is for pages. Do not mix both in one block.

### 5.7 Marketing primitives

- `Micro` — mono label with a 1.5px dot (`dot={false}` to drop it). The canonical
  "small metadata" element.
- `Cross` — 12×12 `+` mark, 1.5px strokes, `currentColor`. Used as a corner
  decoration around hero imagery and as a divider between two `Micro`s.
- `ArrowIcon` — 14×14, 1.5 stroke, translates +0.5 on `group-hover`.
- `ArrowButton` — underlined mono text link with arrow, decoration fades in.

### 5.8 Cards

Standard:

```jsx
<article className="flex h-full flex-col rounded-[15px] border border-line bg-paper-2 p-6 sm:p-8
  transition-colors duration-300 hover:border-line-2 hover:bg-paper">
```

Featured/inverted: `border-ink-950 bg-ink-950 text-paper`, subordinate text
`text-paper/60`–`/80`, list rule `border-paper/15`, and a
`font-mono text-[0.62rem] uppercase tracking-[0.08em] text-accent-soft`
"Most popular" tag pinned `absolute right-6 top-7`.

On dark bands: `rounded-[15px] border border-paper/10 bg-paper/5 p-6 sm:p-9`,
hover `bg-paper/10`.

Bento grid with hairline dividers (no gaps, lines come from the background):

```jsx
<div className="grid gap-px overflow-hidden rounded-[15px] border border-line bg-line sm:grid-cols-3">
  <article className="bg-paper-2 p-6 hover:bg-paper">…</article>
</div>
```

### 5.9 Lists and rows

Rule-separated index rows (blog, FAQ, platform patterns):

```jsx
<li className="border-b border-line first:border-t">
  <div className="grid gap-3 py-8 lg:grid-cols-[160px_minmax(0,1fr)_auto] lg:items-baseline lg:gap-12">
```

Rule-topped text columns (`border-t border-line pt-6`) are the default way to
present a 3-up of principles.

### 5.10 Decorative vocabulary

- **Diamond bullet:** `<span className="h-1.5 w-1.5 rotate-45 bg-accent" />`.
  Replaces discs everywhere outside prose. In FAQ it's a `+` that rotates 45°.
- **Outlined numerals:** two stacked italic Poppins-bold spans, the back one
  offset `left-[3px] top-[3px]` in `accent-soft`, the front one transparent with
  `[-webkit-text-stroke:2px_var(--color-ink-950)]` (or `--color-paper` on dark).
  Used for `01 / 02 / 03` markers. Plain mono numerals
  (`font-mono text-[0.7rem] tabular text-accent-ink`) are the quieter variant.
- **Blueprint grid:** `.grid-backdrop` (paper lines at 8% on dark) and
  `.grid-backdrop-light` (ink at 5% on paper), 56px, radially masked from the top.
- **Dashed rules:** `border-dashed border-line-2` for empty states and
  `border-accent-ink/30-50` for the coupon panel.
- **Ticker separators:** 0.24em rotated accent squares.

### 5.11 Ticker

`components/Ticker.jsx` is a JS `requestAnimationFrame` marquee — deliberately
not CSS, so it survives reduced-motion and browser animation savers. Two
identical halves, shifted by `halfWidth / duration` px per frame, wrapping at
exactly one half width. Pauses off-screen (`IntersectionObserver`) and in hidden
tabs. Always `aria-hidden`. Props: `items`, `duration` (32–58s), `reverse`,
`offset`, `itemClassName`, `separatorClassName`.

Two placements:

- **Footer strip:** `border-b border-line py-4`, items
  `display text-step-1 text-ink-400`, duration 38.
- **Dark band:** `bg-ink-950`, two rows — solid `text-paper` and a second
  reversed row in outline type
  (`text-transparent [-webkit-text-stroke:1.5px_var(--color-paper)] opacity-70`).

### 5.12 Footer

`border-t border-line bg-paper-2`. Ticker strip → `py-16` body in a
`lg:grid-cols-[1.2fr_2.4fr]` grid: mission paragraph (`max-w-[34ch] text-step-1`)
plus a mailto link on the left; four link columns (`grid-cols-2 sm:grid-cols-4`,
`text-[0.8rem]` headings, `space-y-3` links in `text-step--1 text-ink-600`) on the
right. Then a `border-t border-line pt-8` base: logo + `display text-step-6`
wordmark, copyright in `text-step--1 text-ink-500`.

### 5.13 Forms (public)

`Contact` is the reference. `.field` = `rounded-[12px] border border-line-2
bg-paper px-4 py-3`, placeholder `ink-400`, hover border `ink-400`, focus border
`accent-ink` + 3px `accent-soft` ring. Labels `mb-2 block text-step--1 font-medium
text-ink-700`. Errors `mt-2 text-step--1 text-red-700` with
`aria-invalid` + `aria-describedby`. Success is an `accent-soft` panel with a
bold `Check` icon, not a toast.

---

## 6. Section band system

The page is a stack of full-bleed bands. Only these backgrounds exist:

| Band | Classes | Notes |
| --- | --- | --- |
| Paper | `bg-paper` | default, no border |
| Paper-2 | `bg-paper-2` | CTA panels, footer |
| Paper-3 | `bg-paper-3` | reviews |
| Ink | `bg-ink-950 text-paper` | `border-t border-paper/10`, grid backdrop optional |
| Accent | `bg-accent text-paper` | manifesto band; `border-paper/25` on inner tiles |
| Accent-soft | `bg-accent-soft` | offer band, never full width without a border |

Page-level rhythm is roughly: `paper` hero → `ink` ticker band → `paper` value
band → `paper` alternating with `paper-2`/`paper-3` → `ink` closing CTA → footer.
Two adjacent bands should differ; if they must match, use `rule={false}` and let
spacing carry the break.

`PageBackground` will cross-fade the canvas colour behind every section carrying
`data-bg="#hex"` (trigger `top 62%`, 0.8s `power2.out`). It is currently wired but
no section sets the attribute — use it only for high-contrast narrative pages, and
keep the value within the paper family.

---

## 7. Motion

One entrance language: **rise and fade, once**.

```jsx
<Reveal delay={i * 0.08}>…</Reveal>
```

- `Reveal` — `autoAlpha 0 → 1`, `y: 26 → 0`, 1s `power3.out`, `once: true`,
  trigger `top 88%`.
- `SplitHeading` — SplitText on lines with masks, `yPercent: 115 → 0`, stagger
  `0.08`, 1.1s `power4.out`. Waits for `document.fonts.ready`; `immediate` skips
  the scroll trigger for above-the-fold headings. Starts at
  `visibility: hidden` — never render it without the fonts resolving.
- Stagger only within a row; cap delay around `0.25s`.
- Scroll progress bar: 2px `accent-ink`, `scaleX` bound to document progress.
- Hover transitions: 200–300ms for colour/border, 450ms for the sweep,
  300ms for arrow/rotate.
- **Reduced motion is a hard rule:** every band disables animation, content stays
  visible (`opacity: 1`, `transform: none`), tickers become static, `SplitHeading`
  swaps to a plain fade, smooth scrolling is turned off.

---

## 8. Interaction & accessibility rules

- `:focus-visible` → `2px solid accent-ink`, offset `3px`, radius `2px`. Never
  remove it.
- Every decorative element is `aria-hidden="true"`: crosses, diamonds, grids,
  tickers, arrow icons, numbers.
- Tickers are decorative only and are duplicated content — never put real links
  in one.
- Interactive icons carry `aria-label` (menu toggle, copy coupon).
- Copy feedback uses an `aria-live="polite"` `sr-only` region plus a visible
  "Copied" label swap.
- Images: `alt=""` when decorative, `loading="lazy" decoding="async"` below the
  fold, `draggable="false"` on logos.
- Entrances must never leave content invisible if JS fails — no-JS/reduced-motion
  paths must not rely on `autoAlpha` alone.
- Minimum hit area: 44px (`h-11 w-11` for icon buttons).

---

## 9. Copy voice

- Sentence case everywhere, including nav ("For institutions") and buttons.
- Short declarative sentences. Periods at the end of headlines.
- Em dashes for asides; no semicolon chains, no exclamation marks, no emoji.
- Concrete numbers in mono: `01 — 03`, `10 seats`, `9 USDT`, `40% off`,
  `Last updated 2026`.
- Prices are always `<amount> USDT` with the period in mono uppercase below:
  `9 USDT` / `A MONTH`.
- Claims are scoped and honest ("early-stage", "nothing open right now"). Do not
  add marketing superlatives.
- CTA labels are verbs: "Create a free account", "Register an institution",
  "Read the architecture", "Meet the team".

---

## 10. Page templates

### Editorial page (About, Careers, Platform, Team, Docs)

```
PageHero {eyebrow, title, lede}
Section → [two-column split] SectionHeading | Prose
Section → ruled 3-up grid of principles
Section → bordered paper-2 CTA panel (p-10 sm:p-14) + btn-primary
```

### Index page (Blog, Docs index)

```
PageHero
Section → <ul> of rule-separated rows, eyebrow tag | title + excerpt | arrow
Section → inline CTA row: copy left, btn-primary right
```

### Legal

```
PageHero
Section → grid lg:grid-cols-[220px_1fr]
          sticky eyebrow "Last updated 2026" | repeated border-t blocks
          each with h2 display text-step-2 + Prose
```

### Listing / pricing

```
PageHero
Section → error line (text-red-700) → SectionHeading → grid gap-4 cards
        → secondary SectionHeading (mt-20) → grid → mono footnote (mt-12)
Faq band
```

### Landing (`/` only)

Home composes 15 bands from `components/home/*`. Order matters: hero → ticker →
value → proof → manifesto → people → shape → offer → assistant → roles →
plans → reviews → institutions → faq → closing CTA. Each band owns its own
padding and background; `Home.jsx` contains no markup of its own.

---

## 11. Quick reference: the most-copied class strings

```jsx
// page container
"mx-auto w-full max-w-[1240px] px-5 sm:px-7 lg:px-8"

// section
"border-t border-line py-20 sm:py-28"

// page hero
"px-0 pb-16 pt-36 sm:pt-44"

// page h1
"mt-6 max-w-[16ch] text-step-5 text-ink-950 display"

// section h2
"mt-5 max-w-[20ch] text-step-4 text-ink-950 display"

// band headline
"display text-[clamp(2rem,4.2vw,3.6rem)] leading-[1.02] tracking-[-0.02em] text-ink-950"

// lede
"mt-7 max-w-[54ch] text-step-1 leading-[1.5] text-ink-600"

// body / prose
"max-w-[68ch] space-y-6 text-step-0 leading-[1.75] text-ink-700"

// card
"flex h-full flex-col rounded-[15px] border border-line bg-paper-2 p-6 sm:p-8 transition-colors duration-300 hover:border-line-2 hover:bg-paper"

// dark card
"rounded-[15px] border border-paper/10 bg-paper/5 p-6 transition-colors duration-300 hover:bg-paper/10 sm:p-9"

// rule-topped column
"border-t border-line pt-6"

// index row
"grid w-full gap-3 py-8 text-left lg:grid-cols-[160px_minmax(0,1fr)_auto] lg:items-baseline lg:gap-12"

// micro label
"font-mono text-[0.68rem] uppercase tracking-[0.08em]"

// card meta
"font-mono text-[0.62rem] uppercase tracking-[0.08em] text-ink-500"

// diamond
"h-1.5 w-1.5 rotate-45 bg-accent"
```

---

## 12. Do not

- No box-shadows, gradients (beyond the grid backdrops), glassmorphism or blurs,
  except the navbar's `backdrop-blur-md` once scrolled.
- No second accent colour. No purple/pink extension of the periwinkle.
- No `rounded-lg`/`rounded-xl` on cards — 15px or full only.
- No centred body copy. Only short empty states and the 404-ish panels centre.
- No title-case or all-caps headlines (mono labels are the only uppercase text).
- No icon-only nav items, no filled icon buttons, no emoji.
- No new font weights outside Poppins 400/500/600/700.
- No `max-w` on a grid child without `minmax(0,1fr)` on its track.
- No animation besides rise/fade entrances, the sweeps, the tickers and the
  loader — and all of them off under `prefers-reduced-motion`.
