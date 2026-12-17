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
npm run seed         # seed shared fixtures into the deployed tables
npm run synth        # local CDK synth without AWS credentials -> amplify/cdk.out
npm run typecheck    # tsc for shared, amplify, backend, scripts
npm run test:shared  # shared contract/fixture tests
```

Configuration is via environment variables; copy `.env.example` to `.env` and adjust. See
`/amplify/README.md` for prerequisites, sandbox deploy, seeding, and creating test users in each
Cognito group.
