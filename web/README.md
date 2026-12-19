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

## Environment variables

| Variable | Purpose |
|---|---|
| `VITE_USE_MOCK` | Run entirely on mock data |
| `VITE_API_URL` | Backend base URL (live mode) |
| `VITE_MAP_STYLE_URL` | MapLibre style URL |
| `VITE_SEED_CENTER_LAT` / `VITE_SEED_CENTER_LNG` | Fixture center |
| `VITE_SHELTER_ID` | Optional shelter id for `/shelter` |
| `VITE_POLLY_URL` | Optional Polly TTS endpoint for reroute prompts |
