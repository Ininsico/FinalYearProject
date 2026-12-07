# apps/web

The Fablet front end: the marketing site and the student, institution and
operator consoles, in one bundle. React 19, Vite 8, Tailwind v4, React Router 7.

Design rules live in [`docs/design.md`](../../docs/design.md); this file is about
running and extending the app.

## Run it

```sh
npm install
npm run dev        # http://localhost:5173
```

`vite.config.js` proxies `/api` to `127.0.0.1:4000`, so the API must be listening
there. `apps/api` defaults to `PORT=3000`, so run it with `PORT=4000` or change the
proxy — one of the two, or every request 404s.

```sh
npm run build      # production bundle into dist/
npm run preview    # serve the built bundle
npm run lint
```

## Layout

```
src/
├── main.jsx          mounts BrowserRouter + AuthProvider
├── App.jsx           the route map, and the layout shells
├── lib/              data access and session state (no components)
├── components/
│   ├── shell/        the console shell shared by all three dashboards
│   ├── courses/      the course and lesson editors, shared by two consoles
│   ├── knowledge/    the graph canvas, documents table, voice panel
│   ├── billing/      the billing console, shared by both billing pages
│   ├── admin/        console-specific chrome (status badge, nav)
│   └── home/         marketing sections
├── pages/            one file per route, grouped by surface
└── index.css         the design tokens and every shared class
```

## The three things that matter

**1. `lib/auth.jsx` is the only HTTP client.** `api()` adds credentials, rotates
an expired session once on a `401`, and replays the call. Components never call
`fetch` directly — except `pages/Contact.jsx`, which posts to a public endpoint
before any session exists.

**2. Routes are guarded by role, not by path.** `RequireRole` wraps the three
console shells; `GuestRoute` wraps the public auth screens; `MarketingLayout`
redirects any signed-in user to their own console. The full map is in `App.jsx`.

**3. Two editors serve two consoles.** `components/courses/` is parameterised by an
API object (`courses`, `ai`, `structure`, `basePath`), so `pages/admin/Course*` and
`pages/institution/Module*` are twenty-line bindings. Change the editor once and
both surfaces get it.

## Conventions

- **No component owns a session.** Read it from `useAuth()`; the provider keeps
  it warm in the background.
- **Server-side filtering, always.** Lists are paginated and filtered by the API
  because the catalogue, the user list and the subscription list are all larger
  than a page.
- **`components/Markdown.jsx` is the only markdown renderer.** It handles the
  subset the product emits (headings, lists, code, bold/italic). Do not add a
  second one.
- **Charts are imported in exactly one file.** `pages/admin/SubscriptionAnalytics.jsx`
  uses the charting library; everything else draws bars in CSS rather than paying
  for the bundle.
- **Marketing is presentational.** Nothing under `components/home/` or
  `pages/{About,Platform,Domains,Research,…}` calls the API — except `Pricing`,
  which reads the live plan catalogue on purpose.
- **Animation goes through `lib/gsap.js`.** It registers the plugins once and sets
  the shared easing. Importing `gsap` directly risks using a plugin before it is
  registered.

## Adding a screen

1. Add the page under the right `pages/` folder.
2. Register the route in `App.jsx` — under the existing guarded parent, so it
   inherits `RequireRole`. Do not add a new guard.
3. Read data through a `lib/` module. If the endpoint is new, add it there rather
   than inline, so there is one place per API surface.
4. Use the tokens in `index.css`. If a value is not a token, that is usually a
   sign it should be.
5. If it is a console page, add it to that console's `nav` array in
   `components/{dashboard,institution,admin}/*Shell.jsx`.

## Where to look

| Question | File |
| --- | --- |
| Which component renders this URL? | `src/App.jsx` |
| Why did a request succeed after the token expired? | `api()` in `src/lib/auth.jsx` |
| How does checkout work end to end? | `src/components/billing/BillingPanel.jsx` |
| How is the graph drawn? | `src/components/knowledge/GraphCanvas.jsx` |
| How does a voice turn work? | `src/components/knowledge/AssistantPanel.jsx` and `src/lib/voice.js` |
| What are the colours and spacing? | `src/index.css` and `docs/design.md` |
