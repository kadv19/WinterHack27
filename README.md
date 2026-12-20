# Blanket Run

"The dispatcher that heals itself." Donation logistics system whose core promise is that stock
is never double-allocated.

- `/shared`: contract, fixtures, scoring constants (source of truth for backend and web).
- `/amplify`: Amplify Gen 2 backend + custom CDK stack `BlanketRunCore` (Person A).
- `/backend`: Lambda handlers and shared Lambda infrastructure (Person A).
- `/scripts`: seed script (and demo reset scripts later).
- `/web`, `/ai`: frontend and AI/voice helpers (Person B).
- `/docs`: architecture and demo notes.

## Scripts

```bash
npm install
npm run dev          # npx ampx sandbox (deploy backend + generate amplify_outputs.json)
npm run seed         # seed shared fixtures into the deployed tables (idempotent upserts)
npm run seed:reset   # clear all tables and reload the clean demo scenario
npm run synth        # local CDK synth without AWS credentials -> amplify/cdk.out (needs BEDROCK_MODEL_ID only for bedrock/auto)
npm run typecheck    # tsc for shared, amplify, backend, scripts, tests, ai
npm run test:shared  # shared contract/fixture tests
npm run test:backend # backend domain tests (DynamoDB Local via Docker)
npm run test:ai      # AI parse-request unit tests (mocked Bedrock/Transcribe)
npm run test:web     # web vitest suite (mock flow, impact summary, quick request)
npm run build        # production build of /web (PWA service worker + manifest)
npm run race         # A2 stock race test (RACE_TARGET=local|aws)
npm run reroute:e2e  # local mid-route reroute demo with before/after tables
```

AI quick-request variables (see `.env.example` and `docs/REQUESTS.md`):
`PARSER_MODE` (`rules` default, `bedrock`, or `auto`), `TIMEZONE`, `BEDROCK_REGION`,
`BEDROCK_MODEL_ID`, `TRANSCRIBE_REGION`, `TRANSCRIBE_VOICE_BUCKET`. The default `rules` mode is
deterministic, needs no Bedrock access, and returns `parser: "rules"`; `auto` tries Bedrock and
falls back to rules on any error. The AI Lambda lives in `/ai/parse-request/` and is wired into
`BlanketRunCore` for `POST /requests/parse`; `BEDROCK_MODEL_ID` is required at synth/deploy time
only when `PARSER_MODE` is `bedrock` or `auto`. Example outputs for English, Hinglish and vague
requests: `npx tsx ai/parse-request/examples.ts`.

Configuration is via environment variables; copy `.env.example` to `.env` and adjust. See
`/amplify/README.md` for prerequisites, sandbox deploy, seeding, and creating test users in each
Cognito group.

`npm run race` defaults to DynamoDB Local via Docker. Set `RACE_TARGET=aws` (with
`amplify_outputs.json` or `TABLE_*` variables) to run against a deployed sandbox; use
`RACE_HOLD_SECONDS` to shorten the hold-expiry scenario.

## Web app, demo mode, and the 3-minute demo

```bash
cd web
npm install
cp .env.example .env   # VITE_USE_MOCK=true, VITE_DEMO=false by default
npm run dev            # or: npm run build && npm run preview
npm test               # vitest (mock flow, impact summary, quick request)
```

- **`VITE_DEMO=true`** switches on presentation mode: larger type, debug controls hidden
  (mock 409 toggles, demo controls card, ledger raw JSON, reroute mock panel), and a floating
  **Demo driver** presenter panel whose buttons call the same API routes as the UI
  (`generateOffer`, `acceptOffer`, `pickupAllocation`, `deliverAllocation`, `updateNeed`,
  `submitDecision`). It never pre-fills fake data. See `web/.env.example`.
- **Admin Impact page**: `/admin/impact` shows four count-up counters (items delivered,
  shelters served, double-claims prevented, reroutes handled) with a plain-language summary,
  loading/empty/error states, and 15-second refresh. It uses `GET /stats/impact`; in mock mode
  the mock backend derives counters from the ledger, while live mode needs the backend handler
  (tracked in `docs/REQUESTS.md`).
- **Two-device split-screen demo**: phone (volunteer) + desktop admin. In mock mode the mock
  store is shared across tabs via `localStorage` so both windows stay in sync; in live mode use
  two real devices with Cognito accounts. Exact 3-minute steps and timings are in
  [`docs/demo-script.md`](docs/demo-script.md).
- **States & PWA**: every screen has loading/empty/error states, an offline banner is global,
  and the PWA ships a manifest, service worker (`autoUpdate`), favicon, icons, and an install
  prompt (`beforeinstallprompt`).
- **Lighthouse** (mobile volunteer screen, mock mode, `vite preview`): Performance 95,
  Accessibility 100. See `web/README.md` for details.

New web env vars (`VITE_DEMO`, `VITE_USE_MOCK`, `VITE_API_URL`, `VITE_MAP_STYLE_URL`, etc.) are
documented in `web/.env.example`, root `.env.example`, and `web/README.md`.
