# Blanket Run Web

Mobile-first React + Vite + TypeScript PWA for Blanket Run.

## Run (mock mode, no backend needed)

```bash
cd web
npm install
cp .env.example .env   # VITE_USE_MOCK=true by default
npm run dev
```

Open the app and sign in with any email/password in mock mode. Pick a role on the sign-in screen (or use the seeded demo accounts) to land on `/shelter`, `/volunteer`, `/lead`, or `/admin`.

## Build

```bash
npm run build
```

The build passes without `amplify_outputs.json`. Auth config is resolved in this order:
1. `amplify_outputs.json` (generated Amplify Gen 2 outputs), if present
2. `VITE_USER_POOL_ID`, `VITE_USER_POOL_CLIENT_ID`, `VITE_USER_POOL_REGION` env vars

## Mock mode

When `VITE_USE_MOCK=true`:
- Every API call is served from `/shared/fixtures.ts` with ~200ms latency.
- Mutating calls accept a simulated 409 conflict (used by demo buttons) and surface a typed `ConflictError` with `fresh` and `suggestion`.
- All role home screens work without a backend.

## Notes

- API client (`src/api.ts`) is typed from `/shared/contract.ts` and attaches the Cognito ID token + an `Idempotency-Key` on mutating calls.
- `shared/fixtures.ts` reads `process.env.SEED_CENTER_LAT/LNG` (Node-style). `vite.config.ts` maps `VITE_SEED_CENTER_LAT/LNG` into the browser build so `/shared` is not modified.
- No auth tokens are stored in localStorage beyond what Amplify manages.

## Shelter identity (live mode)

`/shelter` uses the first fixture shelter by default. For a live deployment, set `VITE_SHELTER_ID` to the shelter's Locations id (documented in `web/.env.example`). If it is unset or unknown, the app falls back to the first fixture shelter.

## Reroute decisions & voice

When `/me/offers` returns a `pendingDecisions[0]`, `/volunteer` shows a full-screen, 90-second decision card. The prompt is spoken in `en-IN` or `hi-IN` (toggle at the top of the card):

- **Polly:** set `VITE_POLLY_URL` to a POST endpoint expecting JSON `{ "text": "...", "languageCode": "en-IN" }`. It may return raw audio bytes or JSON `{ "audioBase64": "...", "contentType": "audio/mpeg" }` or `{ "audioUrl": "..." }`.
- **Fallback:** if `VITE_POLLY_URL` is unset or fails, the app uses the browser SpeechSynthesis API. Voice answers use the Web Speech API (`SpeechRecognition` / `webkitSpeechRecognition`) when available; every voice action also works by tap, and mic denial or unsupported browsers simply hide the voice panel.

In mock mode (`VITE_USE_MOCK=true`), the volunteer **Demo controls** card includes **Simulate reroute**, which creates an in-transit allocation and a 90-second pending decision. The card's mock panel can force a network error, a 409 timeout conflict, or expire the countdown immediately.

## Demo mode (`VITE_DEMO=true`)

Set `VITE_DEMO=true` (in `web/.env` or the shell) for the recorded/split-screen demo. It is a
presentation layer only and never pre-fills fake data:

- Larger type via `html.demo-mode` (rem base scaled to 118%, with small fixed labels scaled too).
- Debug info hidden: the mock **Demo controls** card, **Next accept → 409** / **Simulate 409**
  checkboxes, the reroute card's mock fault panel, and the ledger's **View before/after JSON**
  disclosure.
- Floating **Demo driver** presenter panel (bottom-right; expanded on desktop, collapsed to a
  small **▸ Demo** button above the bottom nav on phones, **Hide** collapses it). Buttons call
  the real API client routes, so they work in mock mode and live mode:
  - **Find offer** → `POST /offers/generate` near the seed center
  - **Accept offer** → `POST /offers/{offerId}/accept`
  - **Pick up** → `POST /allocations/{allocationId}/pickup`
  - **Deliver** → `POST /allocations/{allocationId}/deliver`
  - **Reduce need** → `PUT /needs/{shelterId}/{itemKey}` below allocated to trigger a reroute
  - **Apply reroute** → `POST /reroute/{allocationId}/decision` with the recommended option
  - **Reset demo data** (mock only) → clears the shared mock store so the demo can run again
- Actions are filtered to the signed-in role in live mode; in mock mode all actions are shown
  so one presenter can drive either screen.
- Mock state is shared across tabs/windows via `localStorage` (`blanket_run_mock_state_v2`) with
  `storage` + in-tab refresh events, so a phone-sized volunteer window and a desktop admin
  window stay in sync. Mock sessions are per-tab (`sessionStorage`), so the two windows can be
  signed in as different roles. Use **Reset demo data** or a hard reload between runs.
- Exact 3-minute split-screen steps and timings: [`../docs/demo-script.md`](../docs/demo-script.md).

## Admin Impact page (`/admin/impact`)

Linked from the admin header/bottom nav (**Impact**) and from `/admin`:

- Four counters with count-up animation (`CountUp`, respects `prefers-reduced-motion`):
  **Items delivered**, **Shelters served**, **Double-claims prevented**, **Reroutes handled**.
- A plain-language summary paragraph composed from the counters (or the optional `summary`
  field from `GET /stats/impact`), plus holds-expired detail when present.
- Loading spinner, error state with Retry, and an empty state when all counters are zero;
  data refreshes every 15 seconds and when the mock store or another tab changes.
- Mock backend derives all counters from ledger Events so they move as the demo runs. Live
  mode needs `backend/handlers/getImpactStats.ts` implemented (request in `docs/REQUESTS.md`).

## Loading, empty, error states, offline & PWA

- Every data screen (`/volunteer`, `/shelter`, `/lead`, `/admin`, `/admin/impact`,
  `/admin/ledger`, `ForecastPanel`, `QuickRequestCard`, `PendingDecision`) shows a spinner
  while first loading, an `ErrorState` with Retry when the first load fails, and an
  `EmptyState` when there is nothing to show.
- `OfflineBanner` is rendered globally in `App.tsx` (including login/signup/404), not only inside
  the authenticated shell, and reacts to `online`/`offline` events.
- PWA: `vite-plugin-pwa` generates the manifest (`Blanket Run` / `BlanketRun`), service worker
  with `autoUpdate`, and icons (`favicon.svg`, `apple-touch-icon.png`, `pwa-192.png`,
  `pwa-512.png`). `InstallPrompt` listens for `beforeinstallprompt`, shows **Install app** /
  **Not now** (dismissal remembered), and hides itself once installed/standalone. `public/robots.txt`
  is included for SEO.
- MapLibre (`MapView`) is code-split behind `LazyMapView` so the idle volunteer screen does not
  download or parse the heavy map bundle; DM Sans loads non-render-blocking with system
  fallbacks.

## Lighthouse (volunteer screen, mock mode, `vite preview`)

Measured with Lighthouse 13.9.1 user-flow navigation at 412×915 mobile emulation (simulated
throttling), signed in as Volunteer, on `http://127.0.0.1:4173/volunteer`:

| Category | Score |
|---|---|
| Performance | **95** |
| Accessibility | **100** |
| Best practices | 100 |
| SEO | 100 |

Fixes that got it there: lazy-loaded MapLibre, non-blocking Google Fonts, removed missing main
landmarks on login/signup/404, bumped low-contrast `text-slate-500` labels and the `btn-warm`
orange to darker accessible shades, enlarged the toast dismiss target to 44px, focus-visible
outlines, and added `robots.txt`. Admin `/admin/impact` desktop also scores Performance 95 /
Accessibility 100.

To reproduce (with Chrome installed):

```bash
cd web
npm run build
npm run preview -- --port 4173 --host 127.0.0.1
# in another terminal, run Lighthouse against http://127.0.0.1:4173 (desktop or mobile)
npx lighthouse http://127.0.0.1:4173/login --preset=desktop --view
```

## Tests

```bash
cd web
npm test          # vitest: 12 tests
npm run typecheck # tsc --noEmit
npm run build     # tsc -b && vite build (PWA service worker generated)
```

`npm test` covers quick-request parsing, mock forecast, impact summary helpers, and the mock
end-to-end flow (offer → accept → pickup → need reduction → reroute decision → delivery) including
shared-state reset and reroute trigger behavior.

## Environment variables

| Variable | Purpose |
|---|---|
| `VITE_USE_MOCK` | Run entirely on mock data |
| `VITE_DEMO` | Presentation mode: larger type, hidden debug controls, Demo driver panel |
| `VITE_API_URL` | Backend base URL (live mode) |
| `VITE_MAP_STYLE_URL` | MapLibre style URL |
| `VITE_SEED_CENTER_LAT` / `VITE_SEED_CENTER_LNG` | Fixture center |
| `VITE_SHELTER_ID` | Optional shelter id for `/shelter` |
| `VITE_POLLY_URL` | Optional Polly TTS endpoint for reroute prompts |
