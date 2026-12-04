# Fablet — Design System

The complete visual system: marketing site, auth screens, and the three consoles.
Everything here is derived from the shipped code, not aspiration.

**Source of truth**

| File | Owns |
| --- | --- |
| `apps/web/src/index.css` | Tokens (`@theme`), component classes (`.btn`, `.field`, `.eyebrow`, `.display`) |
| `apps/web/src/components/layout.jsx` | Marketing primitives: `Container`, `Section`, `PageHero`, `SectionHeading`, `Prose` |
| `apps/web/src/components/home/ui.jsx` | Marketing micro-primitives: `Micro`, `Cross`, `ArrowIcon`, `Pill` |
| `apps/web/src/components/shell/AppShell.jsx` | The console sidebar shell |
| `apps/web/src/components/AuthSplit.jsx` | The auth split frame |

---

## 1. The idea

Warm paper, warm ink, one cold accent. Fablet reads like a printed editorial that
happens to be interactive: hairline rules instead of shadows, generous white
space, oversized sentence-case headlines that end in a full stop, mono
micro-labels for metadata, and flat colour bands that alternate
paper → paper-2 → paper-3 → near-black → periwinkle.

Three surfaces, one identity, deliberately different weights:

- **Marketing** — editorial, spacious, animated. Type on paper; the page is the
  product.
- **Auth** — split screen. A full-height periwinkle panel carries the brand, the
  form sits on paper in a 15px plate.
- **Consoles** — dense, square-cornered, utilitarian. The sidebar is the only
  place accent-soft appears at scale; everything else is hairline tables.

Motion is one restrained entrance per element (rise + fade) plus marquee
tickers, and only on marketing. Nothing bounces, nothing glows, nothing is
rounded to a blob except pill controls.

---

## 2. Colour

All tokens are OKLCH, declared in `@theme`. **Never hardcode a hex in a
component.** The only literal colours in the app are the `#f8f6f1` boot canvas in
`index.html` and the `#f9f7f3` fallback in `PageBackground.jsx`.

### Paper — the canvas

| Token | Value | Use |
| --- | --- | --- |
| `paper` | `oklch(0.976 0.007 85)` ≈ `#f9f7f3` | Default page canvas, `body`, console background |
| `paper-2` | `oklch(0.955 0.010 85)` | Raised cards, footer, code blocks, CTA panels, auth plate, table `<thead>` |
| `paper-3` | `oklch(0.930 0.012 85)` | Third band (Reviews), loader track, mono chips |

### Ink — the text ramp

| Token | Value | Role |
| --- | --- | --- |
| `ink-950` | `oklch(0.20 0.012 60)` | Headlines, primary text, active nav pill |
| `ink-900` | `oklch(0.26 0.012 60)` | Body default (`body`), strong table cells |
| `ink-800` | `oklch(0.33 0.012 60)` | Strong secondary, quotes, ghost button text |
| `ink-700` | `oklch(0.40 0.011 60)` | Body copy in prose/cards, sidebar inactive labels |
| `ink-600` | `oklch(0.47 0.011 60)` | Lede, supporting copy, nav links, table secondary cells |
| `ink-500` | `oklch(0.55 0.010 60)` | Eyebrow, metadata, table headers, timestamps |
| `ink-400` | `oklch(0.63 0.009 60)` | Placeholder, decorations, faintest meta, row chevrons |

### Lines — hairline borders

| Token | Value | Use |
| --- | --- | --- |
| `line` | `oklch(0.885 0.010 85)` | Every 1px hairline on paper: section rules, table rows, card borders |
| `line-2` | `oklch(0.825 0.013 85)` | Stronger borders: ghost buttons, `.field`, dashed empty states, hover |

### Accent — periwinkle `#6367FF`

| Token | Value | Use |
| --- | --- | --- |
| `accent` | `oklch(0.598 0.22 276)` | Full-bleed band, auth panel, diamonds, selected graph node |
| `accent-ink` | `oklch(0.47 0.2 276)` | Text-safe accent: focus outline, scroll bar, numerals, links, active tab underline |
| `accent-soft` | `oklch(0.952 0.035 276)` | `::selection`, chips, console sidebar, offer band fill, numeral shadow |

### Colour rules

- **Accent is cold, paper is warm.** That tension is the entire identity. Never
  introduce a second hue — no purple extension, no teal, no pink.
- Errors are the single sanctioned exception: `text-red-700` on `red-50` /
  `border-red-200`, or `bg-red-100 text-red-800` for a status chip.
- A second semantic family exists only for amber warnings (`bg-amber-100
  text-amber-800`, `border-amber-200`) and emerald success (`bg-emerald-50
  text-emerald-900`). Both are status-only; never decorative.
- On dark bands (`bg-ink-950 text-paper`), subordinate text is
  `text-paper/60`–`text-paper/75` and hairlines are `border-paper/10`
  (occasionally `/15`–`/30`).
- On the accent panel (`bg-accent text-paper`), the same rule: `text-paper/60`,
  `border-paper/25`.
- **No box-shadows anywhere.** Depth comes from bands, hairlines and fills. The
  one exception is the field focus ring: `0 0 0 3px var(--color-accent-soft)`.
- **No gradients** except the blueprint grid backdrops and the two radial washes
  on the auth panel.
- `::selection` = `accent-soft` background on `accent-ink` text.

---

## 3. Typography

Two families, both loaded locally through Fontsource — no network fonts.

- **Poppins** — 400 / 500 / 600 / 700 plus italics. Everything by default.
- **JetBrains Mono Variable** — `font-mono`. Only for micro-labels, numerals,
  prices, code, references and status lines. Always uppercase and tracked when
  it is a label.

CSS vars: `--font-display` and `--font-sans` (both Poppins), `--font-mono`.

### Fluid scale

| Token | Clamp | Use |
| --- | --- | --- |
| `step--1` | `0.78 → 0.83rem` | Meta, nav, small body, button labels, table cells |
| `step-0` | `1.04 → 1.12rem` | Body (also the `body` default) |
| `step-1` | `1.25 → 1.5rem` | Lede, card titles, FAQ questions, node headings |
| `step-2` | `1.6 → 2.15rem` | Card and sub-section headings, `h3`, stat values |
| `step-3` | `2.1 → 3.1rem` | CTA panel headings, **console `h1`** |
| `step-4` | `2.7 → 4.6rem` | Marketing section `h2` |
| `step-5` | `3.4 → 7rem` | Marketing page `h1` (PageHero) |
| `step-6` | `4.2 → 10.5rem` | Footer wordmark |

Bands outside the scale use explicit clamps:
`text-[clamp(2rem,4.2vw,3.6rem)]` for standard band headlines,
`clamp(2.2rem,4.6vw,4.2rem)` for the flagship statement, and
`clamp(2.1rem,6vw,5.4rem)` for the closing CTA.

### Type rules

- Body is `step-0`, `line-height: 1.6`, `letter-spacing: normal`.
- `.display` = Poppins 500, `-0.025em`, `line-height: 1.1`, `text-wrap: balance`.
  It goes on **every** headline. Never add `font-bold` to it.
- **Hero exception:** the home hero uses Poppins 700 with `leading-[0.95]` and
  `tracking-[-0.03em]`. That heavier cut belongs to `/` only.
- `.eyebrow` = mono, `0.68rem`, uppercase, `tracking-[0.2em]`, `text-ink-500`.
  Use it for page and section labels on every surface.
- The marketing `Micro` primitive uses `tracking-[0.08em]` instead. Both exist:
  `eyebrow` for labels, `Micro` inside home bands.
- Card meta is `font-mono text-[0.62rem] uppercase tracking-[0.08em] text-ink-500`.
  Table headers are `font-mono text-[0.66rem] uppercase tracking-[0.14em]
  text-ink-500`. Console micro-chips are `text-[0.62rem] tracking-[0.12em]`.
- **Headlines are sentence case and end with a period.** "Questions, answered."
  "One writes. One signs off." "AI drafts. Instructors decide. You learn."
  Console headings are the exception: no trailing period ("Concept map",
  "Publish modules").
- **Cap every measure.** Headline `max-w-[14ch]`–`max-w-[24ch]`, lede
  `max-w-[54ch]`, console lede `max-w-[72ch]`, body `max-w-[56ch]`–`max-w-[68ch]`.
- Numerals that must line up (prices, counters, stat values, scores) get
  `.tabular`.

---

## 4. Space, layout, radius

### Container

```jsx
<div className="mx-auto w-full max-w-[1240px] px-5 sm:px-7 lg:px-8">
```

The marketing container caps at **1240px**. The navbar uses the same cap with
`px-6 sm:px-8` and `h-[70px]`.

Anything nested inside `Section` must pass `className="px-0"` to `Container` or
the gutter doubles.

**Consoles have no container.** `AppShell` supplies
`px-5 py-8 sm:px-8 sm:py-10` around the `<Outlet />`, so every console page
returns a bare fragment `<>…</>` with no wrapper, no max-width, no padding.

### Vertical rhythm

| Context | Value |
| --- | --- |
| `Section` | `py-20 sm:py-28` + `border-t border-line` by default (`rule={false}` drops it) |
| Home bands managing their own padding | `py-16 sm:py-24` |
| `PageHero` | `pt-36 sm:pt-44 pb-16` — must clear the fixed 70px navbar |
| Heading → content | `mt-12`–`mt-16`; never less than `mt-10` after a `SectionHeading` |
| Console heading → lede | `mt-4` |
| Console heading → content block | `mt-6`–`mt-10` |
| Two-column splits | `gap-12 lg:gap-20` |
| Card grids | `gap-4` (bento), `gap-10` (text columns) |
| Console two-column | `gap-6`, `xl:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]` |

Column ratios actually in use: `0.7/1.3`, `0.8/1.2`, `0.85/1.15`, `0.9/1.1`,
`1.05/0.95`. **Always** `minmax(0,Xfr)` so a long word cannot blow out the grid.

`scroll-margin-top: 6.5rem` on every `[id]` so anchors clear the navbar.

### Radius discipline

Radius is the sharpest signal of which surface you are on.

| Surface | Radius |
| --- | --- |
| Buttons, pills, avatars, loader bar | `rounded-full` |
| Marketing cards, auth plate, offer panel, bento grid | `rounded-[15px]` |
| Inputs (`.field`), coupon box | `rounded-[12px]` |
| Team portrait, markdown / code blocks | `rounded-[3px]` / `rounded-[2px]` |
| **Console panels, tables, cards** | **`0` — square, `border border-line` only** |

The student dashboard is the one console that uses `rounded-[15px]` cards
(`p-3.5`–`p-5`) — including its stat grid and empty-state strip — because it is a
reading surface. The institution and admin consoles are **square-cornered**: they
are operator tools.

Never mix a 15px card with an 8px inner element. Inner radii step down to 12px or
3px, or go fully round.

---

## 5. The three surfaces

### 5.1 Marketing

```jsx
<>
  <PageBackground />   {/* fixed colour layer, driven by sections' data-bg */}
  <ScrollProgress />   {/* 2px accent-ink bar, top of viewport */}
  <Navbar />
  <main>…</main>
  <Footer />
</>
```

Supplied by `MarketingLayout`. Signed-in users are redirected to their console,
so public pages never render for a live session.

### 5.2 Auth

`AuthSplit` — a full-bleed two-column frame, no navbar, no footer.

- **Accent panel** — `bg-accent`, sticky `h-[100dvh]`, `p-10 xl:p-14`. Carries
  the `.grid-backdrop`, a radial paper wash at 80%/10%, a 9rem–12rem italic
  outlined watermark in `-webkit-text-stroke:1.5px paper` at `opacity-30`, the
  light wordmark, a "Back to home" pill, and two `Cross` marks.
- **Form column** — `bg-paper`, `max-w-[440px]` centred.
- **The plate** — `rounded-[15px] border border-line bg-paper-2 p-5 sm:p-7`,
  with two `Cross` marks pinned outside its top-left and bottom-right corners at
  `-2.5`, hidden below `sm`.
- `.auth-plate` tightens fields: `padding .5rem 0`, `font-size .9rem`,
  `border-radius 10px`, label `margin-bottom .3rem`. Auth forms are denser than
  marketing forms.
- `.auth-title` is `clamp(1.3rem, 1.1rem + .8vw, 1.75rem)`.
- `formSide` mirrors the layout: sign-in puts the form right, sign-up and
  institution registration put it left.
- Mobile collapses to a single column: wordmark + back pill in a top bar, plate
  centred in `min-h-[100dvh]`.

`AuthShell` (single-column variants — forgot/reset/verify) is the same plate
centred on paper with the wordmark above it, `max-w-[440px]`.

### 5.3 Console

`AppShell` — `{ nav, footerNote }`, shared by student, institution and admin.

- **Sidebar** — `fixed`, `w-[208px]` expanded / `w-16` collapsed, `bg-accent-soft`.
  Collapse state persists in `localStorage` under `fablet.sidebar`.
- Sidebar header: `h-14`, `border-b border-accent-ink/15`, wordmark left, 32px
  round collapse toggle right.
- Section label: `Menu`, `font-mono text-[0.58rem] uppercase tracking-[0.08em]
  text-ink-700`.
- **Nav item** — `rounded-full py-1.5 text-[0.8rem]`, icon 16px `weight="regular"`.
  Active: `bg-ink-950 text-paper`. Inactive: `text-ink-700` →
  `hover:bg-paper/60 hover:text-ink-950`. Collapsed items centre the icon and
  expose the label through `title`.
- **Sidebar footer** — avatar (28px round, `border-accent-ink/20`, falls back to
  `/defaultprofile.png`), name/email, optional `footerNote`, then a
  `btn btn-ghost h-8` sign-out.
- **Page area** — `px-5 py-8 sm:px-8 sm:py-10`, offset by `lg:pl-[208px]` or
  `lg:pl-16`.
- Mobile: sticky `h-14` bar with wordmark + 40px round menu button; opening shows
  a full-height `w-[240px]` sidebar over a `bg-ink-950/40` scrim at
  `z-[var(--z-modal)]`.

---

## 6. Marketing components

### Navbar

Fixed, 72px, transparent at `scrollY === 0`. Past 8px:
`border-b border-line bg-paper/85 backdrop-blur-md`. Scrolling down past 220px
hides it (`-translate-y-full`); scrolling up reveals. An open mobile menu pins it
visible. Links are `text-step--1`, `ink-600` → `ink-950`, current `ink-950`.
Right cluster: text "Sign in" plus `btn btn-primary h-10` "Get started →".

### PageHero

`eyebrow` → `h1 display text-step-5 max-w-[16ch] mt-6` → lede
`text-step-1 leading-[1.5] text-ink-600 max-w-[54ch] mt-7`. Title animates with
`SplitHeading immediate`; eyebrow and lede with `Reveal` at delays `0 → .05 → .15`.
**No image, no button, no background band.** The hero is type on paper.

### SectionHeading

`eyebrow` → `h2 display text-step-4 max-w-[20ch] mt-5` → lede
`text-step-0 text-ink-600 max-w-[56ch] mt-6`.

Bands that skip it use the **two-zone header**: headline left, `Micro` right,
bottom-aligned via `flex flex-wrap items-end justify-between gap-4`.

### Buttons

`.btn` base: `h-12 rounded-full px-7 text-step--1 font-medium`, inline-flex,
gap-2, `overflow-hidden isolate`. A `::before` layer sweeps in from the left over
450ms `cubic-bezier(0.4,0,0.1,1)`. `:active` drops 1px. `:disabled` fades to 0.5
and kills the sweep.

| Class | Rest | Sweep fill |
| --- | --- | --- |
| `btn-primary` | `bg-ink-950 text-paper` | `accent-ink` |
| `btn-accent` | `bg-accent text-paper` | `ink-950` |
| `btn-ghost` | `border border-line-2 text-ink-800` | `ink-950` (border → ink-950, text → paper) |
| `btn-quiet` | `px-3 text-ink-600` | `accent-soft` |

Height scale: `h-12` default, `h-10` page-header actions, `h-9` row and
pagination actions, `h-8` compact inline (console sign-out).

Pair with a Phosphor arrow (`ArrowRight size={15|16} weight="bold"`) inside
content sections.

### Pills

`components/home/ui.jsx`. Same geometry as `.btn` but the label is **mono**, not
Poppins: `font-mono text-[0.68rem] uppercase tracking-[0.08em]`, gap-2.5.

```jsx
<Pill tone="dark|accent|light|outline|outlineLight" onClick={…}>…</Pill>
```

`Pill` is for marketing bands; `btn btn-*` is for pages. Never mix both in one
block.

### Marketing primitives

- **`Micro`** — mono label with a 1.5px dot (`dot={false}` to drop it). The
  canonical small-metadata element.
- **`Cross`** — 12×12 `+`, 1.5px strokes, `currentColor`. Corner decoration
  around hero imagery, divider between two `Micro`s, corner marks on auth plates.
- **`ArrowIcon`** — 14×14, 1.5 stroke, translates +0.5 on `group-hover`.
- **`ArrowButton`** — underlined mono text link with arrow; decoration fades in.

### Cards

Standard: `rounded-[15px] border border-line bg-paper-2 p-6 sm:p-8`, hover
`border-line-2 bg-paper`.

Featured/inverted: `border-ink-950 bg-ink-950 text-paper`, subordinate text
`text-paper/60`–`/80`, list rule `border-paper/15`, and a "Most popular" tag
`absolute right-6 top-7` in mono `text-[0.62rem] tracking-[0.08em] text-accent-soft`.

On dark bands: `rounded-[15px] border border-paper/10 bg-paper/5 p-6 sm:p-9`,
hover `bg-paper/10`.

Bento grid — no gaps, hairlines come from the background:

```jsx
<div className="grid gap-px overflow-hidden rounded-[15px] border border-line bg-line sm:grid-cols-3">
  <article className="bg-paper-2 p-6 hover:bg-paper">…</article>
</div>
```

### Lists and rows

Rule-separated index rows (blog, FAQ, platform patterns, console merge queue):

```jsx
<li className="border-b border-line first:border-t">
  <div className="grid gap-3 py-8 lg:grid-cols-[160px_minmax(0,1fr)_auto] lg:items-baseline lg:gap-12">
```

Rule-topped text columns (`border-t border-line pt-6`) are the default 3-up of
principles.

### Decorative vocabulary

- **Diamond bullet** — `<span className="h-1.5 w-1.5 rotate-45 bg-accent" />`.
  Replaces discs everywhere outside prose. In the FAQ it is a `+` rotating 45°.
- **Outlined numerals** — two stacked italic Poppins-bold spans; the back one
  offset `left-[3px] top-[3px]` in `accent-soft`, the front transparent with
  `[-webkit-text-stroke:2px_var(--color-ink-950)]` (or `--color-paper` on dark).
  Used for `01 / 02 / 03` markers. The quieter variant is plain mono
  (`font-mono text-[0.7rem] tabular text-accent-ink`).
- **Blueprint grid** — `.grid-backdrop` (paper lines at 8% on dark) and
  `.grid-backdrop-light` (ink at 5% on paper), 56px, radially masked from the top.
- **Dashed rules** — `border-dashed border-line-2` for empty states;
  `border-accent-ink/30`–`/50` for the coupon panel.
- **Ticker separators** — 0.24em rotated accent squares.

### Ticker

`components/Ticker.jsx` is a JS `requestAnimationFrame` marquee, deliberately not
CSS, so it survives reduced-motion and browser animation savers. Two identical
halves, shifted by `halfWidth / duration` px per frame, wrapping at exactly one
half width. Pauses off-screen (`IntersectionObserver`) and in hidden tabs. Always
`aria-hidden`. Props: `items`, `duration` (32–58s), `reverse`, `offset`,
`itemClassName`, `separatorClassName`.

Placements: footer strip (`py-4`, items `display text-step-1 text-ink-400`,
duration 38) and the dark band (`bg-ink-950`, two rows — solid `text-paper` above
a reversed outlined row at `-webkit-text-stroke:1.5px paper opacity-70`).

### Footer

`border-t border-line bg-paper-2`. Ticker strip → `py-16` body in
`lg:grid-cols-[1.2fr_2.4fr]`: mission paragraph (`max-w-[34ch] text-step-1`) and
a mailto link left; four link columns
(`grid-cols-2 sm:grid-cols-4`, `text-[0.8rem]` headings, `space-y-3` links in
`text-step--1 text-ink-600`) right. Then a `border-t border-line pt-8` base:
logo + `display text-step-6` wordmark, copyright in `text-step--1 text-ink-500`.

---

## 7. Console components

### Page header

Console headings are `step-3`, not `step-5`, and take no trailing period.

```jsx
<div className="flex flex-wrap items-end justify-between gap-4">
  <div>
    <p className="eyebrow">Course modules</p>
    <h1 className="display mt-3 text-step-3 text-ink-950">Publish modules</h1>
  </div>
  <button className="btn btn-primary h-10"><Plus size={15} weight="bold" />New course</button>
</div>
<p className="mt-4 max-w-[72ch] leading-relaxed text-ink-600">…</p>
```

The action button is optional; without it, drop the `justify-between` wrapper.

### Tables

The canonical console data block. Square corners, hairline everything.

```jsx
<div className="overflow-hidden border border-line">
  <table className="w-full border-collapse text-left">
    <thead>
      <tr className="border-b border-line bg-paper-2">
        {columns.map((h) => (
          <th scope="col" className="px-4 py-3 font-mono text-[0.66rem] uppercase tracking-[0.14em] text-ink-500">
            {h}
          </th>
        ))}
      </tr>
    </thead>
    <tbody>{/* rows */}</tbody>
  </table>
</div>
```

- **Row** — `border-b border-line last:border-0`, and when clickable:
  `cursor-pointer transition-colors hover:bg-paper-2 focus-visible:bg-paper-2`
  plus `tabIndex={0}` and an `Enter` handler.
- **Two-line cell** — primary `block text-step--1 text-ink-950`, secondary
  `block max-w-[60ch] text-[0.74rem] text-ink-500`.
- **Mono chip** — `border border-line-2 bg-paper-3 px-2 py-0.5 font-mono
  text-[0.62rem] uppercase tracking-[0.12em] text-ink-600`.
- **Trailing affordance** — `<td className="px-4 py-3 text-right text-ink-400">`
  with `CaretRight size={15} weight="bold"`.
- **Loading row** — one `<td colSpan={n} className="px-4 py-10 text-center
  text-step--1 text-ink-500">` containing `CircleNotch` spinning inline.
- **Empty row** — same cell geometry, a short sentence, no icon.
- **Pagination** — `mt-6 flex items-center justify-between border-t border-line
  pt-4`, `btn btn-ghost h-9 px-4 text-step--1` on each side, mono
  `Page X of Y · N items` centred.

### Stat grid

Used on all three Overview pages. The `gap-px` over `bg-line` produces hairline
dividers with no extra markup:

```jsx
<dl className="mt-10 grid gap-px overflow-hidden border border-line bg-line sm:grid-cols-2 lg:grid-cols-4">
  <div className="bg-paper p-6">
    <dt className="flex items-center gap-2 text-ink-500">
      <Icon size={15} weight="regular" aria-hidden="true" />
      <span className="eyebrow">{label}</span>
    </dt>
    <dd className="display mt-4 text-step-3 tabular text-ink-950">{value}</dd>
  </div>
</dl>
```

### Panels

The console panel — square, hairlined, titled:

```jsx
<section className="border border-line bg-paper">
  <header className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-5 py-3">
    <h2 className="display text-step-1 text-ink-950">{title}</h2>
    {action}
  </header>
  <div className="p-5">{children}</div>
</section>
```

Panels pair into `grid gap-6 xl:grid-cols-2`, or a focused
`grid gap-6 xl:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]` for canvas-plus-detail.

### Filter toolbar

```jsx
<div className="mt-8 flex flex-wrap items-center gap-4">
  <label className="relative min-w-[240px] flex-1">
    <span className="sr-only">Search accounts</span>
    <MagnifyingGlass size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-ink-400" aria-hidden="true" />
    <input className="field pl-9" placeholder="Search name or email" />
  </label>
  <label className="flex items-center gap-2 text-step--1 text-ink-600">
    Role
    <select className="field w-[160px] py-2">…</select>
  </label>
</div>
```

### Tabs

Only one tab pattern exists. Active tab is marked with an accent underline, not a
pill:

```jsx
<nav aria-label="… sections" className="mt-6 flex flex-wrap gap-1 border-b border-line">
  <Link
    aria-current={active ? "page" : undefined}
    className={`-mb-px border-b-2 px-4 py-2.5 text-step--1 transition-colors ${
      active ? "border-accent-ink text-ink-950" : "border-transparent text-ink-600 hover:text-ink-950"
    }`}
  >{label}</Link>
</nav>
```

An optional count badge sits inline: `ml-2 inline-flex min-w-[1.15rem]
justify-center rounded-full bg-accent-soft px-1.5 py-0.5 font-mono
text-[0.58rem] tabular text-accent-ink`.

### Status chips

`StatusBadge` is a **square** bordered chip — not a pill:

```
inline-flex items-center border px-2 py-0.5
font-mono text-[0.62rem] uppercase tracking-[0.12em]
```

| Status | Tone |
| --- | --- |
| `trialing` | `border-accent/40 bg-accent-soft text-accent-ink` |
| `active`, `published` | `border-emerald-700/25 bg-emerald-700/10 text-emerald-800` |
| `canceled`, `draft` | `border-line-2 bg-paper-3 text-ink-600` |
| `expired` | `border-red-700/30 bg-red-700/10 text-red-700` |

Anything not in that map falls back to the `canceled` tone. Note the pattern: a
translucent border plus a matching 10% fill of the same hue — that is how every
semantic chip is built, and it works on both paper and dark bands.

The knowledge graph adds its own rounded variant for processing states
(`rounded-full bg-amber-100 text-amber-800` while extracting, chunking, indexing,
graphing or merging) because those are transient, not terminal.

### Charts

`recharts` is the only visualisation library, used in exactly one file. The
pattern: a `Panel`, a fixed-height `<div className="h-[260px]">`, then
`ResponsiveContainer` at 100%/100%.

Colours are read from CSS custom properties at runtime with a hardcoded fallback
map — never hardcode the accent:

```jsx
const readCssVar = (name, fallback) => {
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim()
  return value || fallback
}
```

Chart chrome is minimal: `CartesianGrid stroke={line} strokeDasharray="3 6"` with
`vertical={false}` on vertical-axis charts and `horizontal={false}` on horizontal
ones, `tickLine={false}`, `axisLine={false}` on the Y axis, tooltip
`background: paper, border: 1px solid line, borderRadius: 3, fontSize: 12`.

Bar radius is `[3,3,0,0]` vertical (`maxBarSize={38}`) and `[0,3,3,0]` horizontal
(`maxBarSize={26}`). Donuts use `innerRadius="58%" outerRadius="84%"
paddingAngle={2} stroke="none"`.

The non-library alternative is the CSS bar list in the student dashboard — a
`h-1.5 rounded-full bg-paper-3` track with a `bg-accent` fill sized by
percentage.

### Forms (console and public)

`.field` = `rounded-[12px] border border-line-2 bg-paper px-4 py-3`, placeholder
`ink-400`, hover border `ink-400`, focus border `accent-ink` plus a 3px
`accent-soft` ring. Labels `mb-2 block text-step--1 font-medium text-ink-700`.
Inline field errors `mt-2 text-step--1 text-red-700` with `aria-invalid` and
`aria-describedby`.

Inline edit cells override width and padding:
`className="field w-[150px] py-1.5 text-step--1"`.

---

## 8. Section bands (marketing)

The page is a stack of full-bleed bands. Only these backgrounds exist:

| Band | Classes | Notes |
| --- | --- | --- |
| Paper | `bg-paper` | Default, no border |
| Paper-2 | `bg-paper-2` | CTA panels, footer |
| Paper-3 | `bg-paper-3` | Reviews |
| Ink | `bg-ink-950 text-paper` | `border-t border-paper/10`, grid backdrop optional |
| Accent | `bg-accent text-paper` | Manifesto band; `border-paper/25` on inner tiles |
| Accent-soft | `bg-accent-soft` | Offer band, never full width without a border |

Rhythm: `paper` hero → `ink` ticker band → `paper` value band → `paper`
alternating with `paper-2`/`paper-3` → `ink` closing CTA → footer. Two adjacent
bands should differ; if they must match, use `rule={false}` and let spacing carry
the break.

`PageBackground` cross-fades the canvas behind every section carrying
`data-bg="#hex"` (trigger `top 62%`, 0.8s `power2.out`). It is wired but no
section currently sets the attribute. Reserve it for high-contrast narrative
pages, and keep the value inside the paper family.

---

## 9. Motion

One entrance language: **rise and fade, once.**

```jsx
<Reveal delay={i * 0.08}>…</Reveal>
```

- **`Reveal`** — `autoAlpha 0 → 1`, `y: 26 → 0`, 1s `power3.out`, `once: true`,
  trigger `top 88%`.
- **`SplitHeading`** — SplitText on lines with masks, `yPercent: 115 → 0`, stagger
  `.08`, 1.1s `power4.out`. Waits for `document.fonts.ready`; `immediate` skips
  the scroll trigger for above-the-fold headings. It starts at
  `visibility: hidden` — never render it where fonts may not resolve.
- Stagger only within a row; cap delay around `0.25s`.
- Scroll progress bar: 2px `accent-ink`, `scaleX` bound to document progress.
- Hover transitions: 200–300ms for colour and border, 450ms for the sweep, 300ms
  for arrow translate and icon rotation.
- The graph canvas is **not animated**: it runs a fixed-iteration layout in a
  `useMemo`, so there is no loop to disable and the same data always renders
  identically.
- **Reduced motion is a hard rule.** Every band disables animation, content stays
  visible (`opacity: 1`, `transform: none`), tickers become static, `SplitHeading`
  swaps to a plain fade, smooth scrolling is turned off, and loaders stop.

---

## 10. Interaction and accessibility

- `:focus-visible` → `2px solid accent-ink`, offset `3px`, radius `2px`. Never
  remove it.
- Every decorative element is `aria-hidden="true"`: crosses, diamonds, grids,
  tickers, arrow icons, numerals.
- Tickers are decorative and duplicated — never put a real link in one.
- Interactive icons carry `aria-label` (menu toggle, copy coupon, row actions).
- Copy feedback uses an `aria-live="polite"` `sr-only` region plus a visible
  "Copied" swap.
- Errors are `role="alert"`; success and status are `role="status"`.
- Asynchronous actions follow `setBusy(key)` → `setError("")` → `await` →
  `catch (err) { setError(err.message) }` → `finally { setBusy("") }`, with the
  busy value keyed by id or action name.
- Images: `alt=""` when decorative, `loading="lazy" decoding="async"` below the
  fold, `draggable="false"` on logos, `onError` fallback on avatars.
- Entrances must never leave content invisible if JS fails. No-JS and
  reduced-motion paths must not rely on `autoAlpha` alone.
- Minimum hit area: 44px (`h-11 w-11` for icon-only buttons).
- Confirmations use `window.confirm`. There are no modals, drawers or toasts in
  the codebase — do not introduce one for a single action.

---

## 11. Copy voice

- **Sentence case everywhere**, including nav ("For institutions") and buttons.
- Short declarative sentences. Marketing headlines end with a period; console
  headings do not.
- Em dashes for asides. No semicolon chains, no exclamation marks, no emoji.
- Concrete numbers in mono: `01 — 03`, `10 seats`, `9 USDT`, `40% off`,
  `Last updated 2026`.
- Prices are always `<amount> USDT`, with the period in mono uppercase below:
  `9 USDT` / `A MONTH`.
- Claims are scoped and honest — "early-stage", "nothing open right now". No
  marketing superlatives.
- CTA labels are verbs: "Create a free account", "Register an institution",
  "Read the architecture", "Meet the team".
- Console empty states state the next action, not the absence: "No courses yet —
  create your first one."

---

## 12. Page templates

### Editorial (About, Careers, Platform, Team, Docs)

```
PageHero {eyebrow, title, lede}
Section → [two-column split] SectionHeading | Prose
Section → ruled 3-up grid of principles
Section → bordered paper-2 CTA panel (p-10 sm:p-14) + btn-primary
```

### Index (Blog, Docs index)

```
PageHero
Section → <ul> of rule-separated rows: eyebrow tag | title + excerpt | arrow
Section → inline CTA row: copy left, btn-primary right
```

### Legal

```
PageHero
Section → grid lg:grid-cols-[220px_1fr]
          sticky eyebrow "Last updated 2026" | repeated border-t blocks,
          each h2 display text-step-2 + Prose
```

### Listing / pricing

```
PageHero
Section → error line → SectionHeading → grid gap-4 cards
        → secondary SectionHeading (mt-20) → grid → mono footnote (mt-12)
Faq band
```

### Landing (`/` only)

15 bands composed from `components/home/*`, in a fixed order: hero → ticker →
value → proof → manifesto → people → shape → offer → assistant → roles → plans →
reviews → institutions → faq → closing CTA. Each band owns its own padding and
background; `Home.jsx` contains no markup of its own.

### Auth

```
AuthSplit {formSide, watermark, backdrop}
  accent panel: grid + radial wash + outlined watermark + wordmark + back pill
  form column: plate (rounded-[15px], paper-2, corner crosses)
    h1 display text-step-3 → optional subtitle → children (form)
    mono "Built by Artdevelopers" footer
```

### Console list page

```
header: eyebrow + h1 (step-3) + optional h-10 action
lede (max-w-[72ch])
error / notice alerts (mt-5)
table (mt-6): hairline border, paper-2 thead, hover rows, caret affordance
pagination (mt-6) when > 1 page
```

### Console detail page

```
back action + header
two-column grid gap-6 xl:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]
left: primary panel (table, canvas, or form)
right: context panel (metadata, provenance, relationships)
```

---

## 13. Quick reference: the most-copied class strings

```jsx
// marketing container
"mx-auto w-full max-w-[1240px] px-5 sm:px-7 lg:px-8"

// marketing section
"border-t border-line py-20 sm:py-28"

// page hero
"px-0 pb-16 pt-36 sm:pt-44"

// marketing h1
"mt-6 max-w-[16ch] text-step-5 text-ink-950 display"

// marketing h2
"mt-5 max-w-[20ch] text-step-4 text-ink-950 display"

// band headline
"display text-[clamp(2rem,4.2vw,3.6rem)] leading-[1.02] tracking-[-0.02em] text-ink-950"

// lede (marketing)
"mt-7 max-w-[54ch] text-step-1 leading-[1.5] text-ink-600"

// body / prose
"max-w-[68ch] space-y-6 text-step-0 leading-[1.75] text-ink-700"

// marketing card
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

// —— console ——

// console h1 (no trailing period)
"display mt-3 text-step-3 text-ink-950"

// console lede
"mt-4 max-w-[72ch] leading-relaxed text-ink-600"

// console panel
"border border-line bg-paper"

// console panel header
"flex flex-wrap items-center justify-between gap-3 border-b border-line px-5 py-3"

// console table wrapper
"overflow-hidden border border-line"

// console table header cell
"px-4 py-3 font-mono text-[0.66rem] uppercase tracking-[0.14em] text-ink-500"

// console clickable row
"cursor-pointer border-b border-line transition-colors last:border-0 hover:bg-paper-2 focus-visible:bg-paper-2"

// console hairline stat grid
"grid gap-px overflow-hidden border border-line bg-line sm:grid-cols-2 lg:grid-cols-4"

// console error
"role=alert mt-5 flex items-start gap-2 text-step--1 text-red-700"

// —— auth ——

// auth plate
"rounded-[15px] border border-line bg-paper-2 p-5 sm:p-7"

// auth form column
"flex min-h-[100dvh] flex-col bg-paper"
```

---

## 14. Do not

- **No box-shadows**, gradients (beyond the grid backdrops and the two auth
  radial washes), glassmorphism, or blurs — except the navbar's and console
  mobile bar's `backdrop-blur-md`.
- **No second accent colour.** No purple or pink extension of the periwinkle.
- **No radius on institution or admin consoles.** They are square. Only the
  student dashboard and marketing use `rounded-[15px]`.
- No `rounded-lg` / `rounded-xl` anywhere — 15px, 12px, 3px, or full.
- No centred body copy. Only short empty states and the 404-ish panels centre.
- No title-case or all-caps headlines. Mono labels are the only uppercase text.
- No icon-only nav items, no filled icon buttons, no emoji.
- No font weights outside Poppins 400/500/600/700.
- No `max-w` on a grid child without `minmax(0,1fr)` on its track.
- No animation besides rise/fade entrances, the sweeps, the tickers and the
  loader — and all of them off under `prefers-reduced-motion`.
- No modals, drawers or toasts. Use inline alerts and `window.confirm`.
- No hardcoded hex in a component. Read the token or the CSS variable.
- No marketing container inside a console page, and no console setup on a
  marketing page.
