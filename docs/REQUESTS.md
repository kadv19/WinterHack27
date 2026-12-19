# Requests to Person A (backend / CDK)

## B4 — Wire `POST /requests/parse` to the AI Lambda and provision voice-note infra

The AI handler lives in `/ai/parse-request/` (Person B owns `/ai`, `/web`). Please wire it into the `BlanketRunCore` stack. Do **not** route it to the existing stub `backend/handlers/parseRequest.ts`.

### Route

- **Method / path:** `POST /requests/parse` (already declared as `API_ROUTES.parseRequest` in `/shared/contract.ts`; role check `shelter`/`admin` stays in the handler via `requireRole`).
- **Lambda entry:** `/ai/parse-request/handler.ts`, exported function name `handler`.
- **Timeout:** **60 seconds** (Bedrock Converse + up to 15s Transcribe polling + cleanup). Memory 512 MB is fine.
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
