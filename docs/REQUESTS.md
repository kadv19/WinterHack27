# Requests to Person A (backend / CDK)

## H4 — Deterministic rules parser (default) + Bedrock toggle

- **Shared contract change:** `ParsedRequestSchema` now accepts an optional additive
  `parser?: "rules" | "bedrock"` field, and `PARSER_MODES` / `PARSER_KINDS` are exported from
  `/shared/contract.ts`. No existing response shape breaks; `parser` is optional for stored/replayed
  responses.
- **Default mode:** `PARSER_MODE=rules` uses the pure `parseRules` function in
  `/ai/parse-request/rules.ts`; no Bedrock call and no model id required. `bedrock` uses Converse;
  `auto` tries Bedrock and falls back to rules on any error or invalid output. `TIMEZONE` defaults
  to `Asia/Kolkata` for relative deadlines.
- **Stack changes:** `RouteHandlerParseRequest` receives `PARSER_MODE`, `TIMEZONE`, and optional
  `BEDROCK_REGION` / `BEDROCK_MODEL_ID`; `BEDROCK_MODEL_ID` is required at synth only for
  `bedrock`/`auto`. Voice Transcribe/S3 IAM is always granted; `bedrock:InvokeModel` is granted
  only for `bedrock`/`auto`. Region mismatch and voice-bucket checks remain unchanged.
- **Ledger:** `PARSE_REQUEST` Events include `parser` (`rules`, `bedrock`, or `none` when Bedrock
  was selected but failed before producing a valid parse), and the idempotency record replays the
  stored response including `parser`.

## B4 — Wire `POST /requests/parse` to the AI Lambda and provision voice-note infra

The AI handler lives in `/ai/parse-request/` (Person B owns `/ai`, `/web`). Please wire it into the `BlanketRunCore` stack. Do **not** route it to the existing stub `backend/handlers/parseRequest.ts`.

### Route

- **Method / path:** `POST /requests/parse` (already declared as `API_ROUTES.parseRequest` in `/shared/contract.ts`; role check `shelter`/`admin` stays in the handler via `requireRole`).
- **Lambda entry:** `/ai/parse-request/handler.ts`, exported function name `handler`.
- **Timeout:** **29 seconds** (Bedrock Converse + up to 15s Transcribe polling + cleanup). Memory 512 MB is fine.
- **Idempotency:** requires `Idempotency-Key` header; writes the result and a `PARSE_REQUEST` event in one `TransactWriteItems` on the Idempotency + Events tables.
- **Errors:** returns `400 { code: "TRANSCRIBE_FAILED" }` when a voice note cannot be transcribed and no typed text was provided, so the UI can ask the user to type. Model/parse failures return HTTP 200 with `status: "needs_confirmation"` and never 500.

The stack currently creates `${route.name}.ts` under `backend/handlers/`, so `parseRequest` resolves to `backend/handlers/parseRequest.ts`. Please special-case `parseRequest` to use the `/ai/parse-request/handler.ts` entry (or add a thin re-export if you prefer; we did not edit `/backend`).

### Environment variables for the `RouteHandlerParseRequest` Lambda

Already provided by `routeEnv` (keep them):
- `TABLE_EVENTS`
- `TABLE_IDEMPOTENCY`
- `AWS_REGION`

Add:
- `BEDROCK_REGION` — region for the Bedrock Runtime client.
- `BEDROCK_MODEL_ID` — model or inference-profile id for `ConverseCommand` (never hardcoded in code).
- `TRANSCRIBE_REGION` — region for Transcribe + S3 clients (fallback: `AWS_REGION`).
- `TRANSCRIBE_VOICE_BUCKET` — name of the private S3 bucket below (optional in code: if unset, voice notes return `TRANSCRIBE_FAILED` and typed text still works, but voice requires it).

Add these variables to `.env.example` / stack props as appropriate; `/ai` reads them via `process.env`.

### DynamoDB grants

Add `parseRequest` to `routeGrants`:
- read/write: `eventsTable`, `idempotencyTable`
- **no** access to Bundles, Needs, Offers, Allocations, Decisions, Locations, ShelterStats — this Lambda must never mutate stock or needs.

### IAM actions

1. **Bedrock**
   - Action: `bedrock:InvokeModel`
   - Resource: the configured model's ARN. For a foundation model:
     `arn:aws:bedrock:${BEDROCK_REGION}::foundation-model/${BEDROCK_MODEL_ID}`
   - If `BEDROCK_MODEL_ID` is an inference profile id, also grant the inference profile ARN:
     `arn:aws:bedrock:${BEDROCK_REGION}:${ACCOUNT_ID}:inference-profile/${...}`
     and `bedrock:InvokeModel` on the foundation model ARNs it routes to (for cross-region profiles, the destination-region foundation models). Using `ModelArn`/`grantInvokeModel` helpers or a scoped IAM policy based on the env var is fine.

2. **Transcribe**
   - Actions: `transcribe:StartTranscriptionJob`, `transcribe:GetTranscriptionJob`
   - Resource: `*` (or scope to transcription-job ARNs if your CDK policy supports it; Transcribe batch job permissions are typically wildcard).

3. **S3 (voice notes)**
   - Actions: `s3:PutObject`, `s3:GetObject`, `s3:DeleteObject`
   - Resources:
     - `arn:aws:s3:::${TRANSCRIBE_VOICE_BUCKET}/voice/*`
     - `arn:aws:s3:::${TRANSCRIBE_VOICE_BUCKET}/transcripts/*`

### New S3 bucket

Create a private bucket (e.g. `BlanketRunVoiceBucket`) and pass its name as `TRANSCRIBE_VOICE_BUCKET`:
- Block all public access; encryption SSE-S3 (or SSE-KMS if preferred).
- Lifecycle rule: expire objects under `voice/` and `transcripts/` after **1 day** (safety net; the Lambda deletes both after transcribing).
- No CORS needed; the browser never talks to S3 — it sends base64 audio to the Lambda.

### Notes

- `Content-Type`/`Authorization`/`Idempotency-Key` are already allowed by the HTTP API CORS config.
- Handler imports shared HTTP helpers from `/backend/lib/http.ts` and `/backend/lib/roles.ts` (read-only; not modified). Please keep those exports stable.
- Unit tests live in `/ai/parse-request/**/*.test.ts` and run with `npm run test:ai`.

## B5 — Implement `GET /stats/impact` for the admin Impact page

The web `/admin/impact` page (and the stat cards on `/admin`) call `api.getImpactStats()` → `GET /stats/impact` (`ImpactStatsSchema` in `/shared/contract.ts`, role `admin`).
`backend/handlers/getImpactStats.ts` currently returns `notImplemented()`, so in live mode the page shows its error state with a Retry button (it does not show fake numbers). In mock mode the page is fully populated.

Please derive the counters from the append-only Events table (ledger):
- `itemsDelivered`: sum of delivered quantities from `ALLOCATION_DELIVERED` events (`after.qty` or the allocation's `qty`).
- `sheltersServed`: distinct shelters that received at least one `ALLOCATION_DELIVERED`.
- `conflictsPrevented`: count of `CONFLICT_PREVENTED` events (write one whenever a conditional transaction fails with `ConditionalCheckFailed` / returns 409, including offer/need/bundle conflicts).
- `reroutesHandled`: count of completed reroute outcomes (`REROUTE_DECISION_DECIDED` + `REROUTE_EXECUTED` + `REROUTE_DECISION_TIMED_OUT`, deduplicated per decision id if both decided and executed are emitted).
- `holdsExpired`: count of `HOLD_EXPIRED` + `OFFER_EXPIRED` events.
- Optional `summary`: a short plain-language sentence; if omitted the UI composes one from the counters.

No request-body or idempotency key is needed (GET). Errors: `401/403` only.

## B6 — Implement `POST /reroute/{allocationId}/decision` (and Needs stream trigger) for live reroutes

`backend/handlers/submitDecision.ts` currently returns `notImplemented()`, so the volunteer reroute decision card can submit choices in mock mode only.
The web card sends `RerouteDecisionRequestSchema`: `{ decisionId, option: "A" | "B" | "C", shelterId?, qty? }` (option C requires `shelterId` and `qty <= surplusQty`) with an `Idempotency-Key` header. It expects `DecisionSchema` back, and on a timeout/duplicate returns HTTP 409 with `ConflictError` fresh/suggestion so the card can auto-apply the recommended option and continue.

Also needed for the end-to-end live demo: the DynamoDB Stream on Needs must detect `qtyNeeded < qtyAllocated`, release/re-offer HELD/CLAIMED allocations quietly, and for IN_TRANSIT allocations write a `Decisions` item (task token, 90s waitForTaskToken) and send the task to Step Functions (`createDecision`/`computeOptions`/`executeDecision`/`executeDefault` are still stubs). `GET /forecast` is also a stub (`backend/handlers/getForecast.ts`); the Forecast panel already handles its error/empty state.

No changes were made to `/backend`, `/amplify`, `/shared`, `/scripts`, or `/tests`.
