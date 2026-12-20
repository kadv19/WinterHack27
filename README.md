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
npm run synth        # local CDK synth without AWS credentials -> amplify/cdk.out (needs BEDROCK_MODEL_ID)
npm run typecheck    # tsc for shared, amplify, backend, scripts, tests, ai
npm run test:shared  # shared contract/fixture tests
npm run test:backend # backend domain tests (DynamoDB Local via Docker)
npm run test:ai      # AI parse-request unit tests (mocked Bedrock/Transcribe)
npm run race         # A2 stock race test (RACE_TARGET=local|aws)
npm run reroute:e2e  # local mid-route reroute demo with before/after tables
```

AI quick-request variables (see `.env.example` and `docs/REQUESTS.md`):
`BEDROCK_REGION`, `BEDROCK_MODEL_ID`, `TRANSCRIBE_REGION`, `TRANSCRIBE_VOICE_BUCKET`.
The AI Lambda lives in `/ai/parse-request/` and is wired into `BlanketRunCore` for
`POST /requests/parse`; `BEDROCK_MODEL_ID` is required at synth/deploy time. Example outputs for
English, Hinglish and vague requests: `npx tsx ai/parse-request/examples.ts`.

Configuration is via environment variables; copy `.env.example` to `.env` and adjust. See
`/amplify/README.md` for prerequisites, sandbox deploy, seeding, and creating test users in each
Cognito group.

`npm run race` defaults to DynamoDB Local via Docker. Set `RACE_TARGET=aws` (with
`amplify_outputs.json` or `TABLE_*` variables) to run against a deployed sandbox; use
`RACE_HOLD_SECONDS` to shorten the hold-expiry scenario.
