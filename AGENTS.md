# Blanket Run: Agent Context

Read this fully before doing anything. It is the source of truth for what we are building, why, and the rules you must not break.

## 1. What we are building and why

Volunteer groups collect donated blankets and jackets at several collection points. Shelters need them, urgently on cold nights. Today this is coordinated over WhatsApp groups and spreadsheets, which causes four real failures:

1. Two volunteers go for the same bundle; one drives for nothing.
2. Stock numbers are wrong (double-counted, already given away, never re-counted).
3. A shelter's needs change while a volunteer is already driving ("we are covered now").
4. Nobody knows what shelters will need tomorrow, so stock sits in the wrong place.

Blanket Run fixes this: it matches bundles to the shelter that needs them most, guarantees stock accuracy with atomic database transactions, and heals itself when needs change mid-route by asking the driver (by voice) what to do with the surplus.

Tagline: The dispatcher that heals itself.

This is a hackathon project (AWS themed, required services: Amplify, Lambda, DynamoDB). It is judged mostly on a 3-minute demo video. Previous winners were: voice-first, silent until needed, closed-loop (detect, act, escalate, acknowledge, close), guardrailed (allowlists, policies, scoped autonomy), and honest about data quality. Design every feature so it can be shown in a short, visual demo, and keep the hard part (concurrency and mid-route change) rock solid.

## 2. Users (roles = Cognito groups)

| Role (group) | Does what |
|---|---|
| shelter | Sends needs by text or voice note, edits or reduces needs anytime |
| volunteer | Receives offers, accepts, drives, answers mid-route decision cards by voice or tap |
| lead | Runs a collection point: logs incoming bundles, confirms counts |
| admin | Sees the map, ledger, forecasts, impact stats |

## 3. Glossary (use these exact words in code)

- **Collection point**: where donated items are stored. **Hub / Distribution center**: the central collection point items can be returned to.
- **Bundle**: a counted lot of one item type and size at a collection point (e.g. 30 adult-M blankets).
- **Need**: a shelter's request for an item type and size, with a deadline.
- **Offer**: a time-limited proposal to a specific volunteer: carry this bundle (or part) to this shelter.
- **Hold**: the temporary reservation of a bundle while an offer is pending (120 seconds).
- **Allocation**: an accepted offer; the record of "volunteer X carries qty Y of bundle Z to shelter S".
- **Reroute**: what happens when a shelter reduces a need while an allocation is in transit.
- **Decision**: the 3-option card the driver answers during a reroute.
- **Freshness**: how recently a bundle's count was physically confirmed.
- **Ledger / Events**: append-only audit trail of every state change.

## 4. Stack and conventions

- Language: TypeScript (strict) everywhere. Node 20 Lambdas. AWS SDK v3 (`@aws-sdk/client-dynamodb`, `@aws-sdk/lib-dynamodb`). Validation with `zod`. Tests with `vitest`.
- Backend: Amplify Gen 2 (`defineBackend`, `defineAuth`, hosting). Tables, HTTP API, Step Functions, schedules and Lambdas live in one custom CDK stack (`backend.createStack("BlanketRunCore")`) using `NodejsFunction`, to avoid cross-stack circular dependencies. Do not use `defineFunction` for functions that need table access.
- API: API Gateway HTTP API with a Cognito JWT authorizer. JSON in and out. Role is read from the `cognito:groups` claim.
- Frontend: React + Vite + TypeScript PWA, mobile-first. Map with `maplibre-gl`; style URL from `VITE_MAP_STYLE_URL` (Amazon Location Service in prod, public tiles in dev).
- AI: Amazon Bedrock Converse API. Region and model are env vars (`BEDROCK_REGION`, `BEDROCK_MODEL_ID`); never hardcode.
- Voice: Amazon Transcribe and Polly (languages `en-IN`, `hi-IN`) with browser SpeechSynthesis / Web Speech API fallback. Every voice feature MUST have a tap fallback.
- Time: all timestamps are epoch milliseconds (`number`). Use `Date.now()` in Lambdas.
- IDs: ULIDs.
- Config: everything via environment variables; no secrets or account IDs in code.
- Seed data: centered on `SEED_CENTER_LAT` / `SEED_CENTER_LNG` env vars. Simulated data must carry `simulated: true`.

Repo layout:

```
/amplify  Amplify backend and CDK (owner: Person A)
/backend  Lambda source (owner: Person A)
/tests    race and integration tests (owner: Person A)
/web      React app (owner: Person B)
/ai       Bedrock and voice helpers (owner: Person B)
/shared   contract.ts, fixtures.ts, scoring-constants.ts (changes announced to both)
/scripts  seed and demo reset
/docs     architecture and demo script
```

Ownership rule: never edit the other person's folders. If you need a change there, write the request in `/docs/REQUESTS.md`.

## 5. Non-negotiable invariants

1. **Atomic stock changes.** Every mutation that changes stock, a hold, an allocation or a need uses a single `TransactWriteItems` with `ConditionExpression`s. Never read-then-write.
2. **Ledger.** Every mutation writes an Events entry inside the same transaction.
3. **Idempotency.** Every mutating endpoint accepts an `Idempotency-Key` header. Store the key item in the same transaction (`attribute_not_exists`); on a duplicate, return the stored result.
4. **Conflicts are normal.** `TransactionCanceledException` with `ConditionalCheckFailed` maps to HTTP 409 with a body containing the fresh state and a suggested alternative. Never 500.
5. **No TTL for logic.** Holds and claims expire by comparing `holdUntil` / `expiresAt` to `Date.now()` in conditions. DynamoDB TTL is for cleanup only.
6. **Invariant to protect:** for every need, `qtyAllocated <= qtyNeeded` at all times except during a reroute (when it is reduced), and no bundle is ever in two allocations.
7. **LLM output is untrusted.** Validate with `zod`, ground it in the item catalog, and never let a model call mutate stock directly. Low confidence means ask the user to confirm.
8. Role checks in every Lambda; a volunteer can only act on their own offers and allocations.
9. Voice and AI always degrade gracefully (tap fallback, "needs confirmation" state).

## 6. Bundle state machine

```
AVAILABLE --offer created--> HELD --accept--> CLAIMED --pickup--> IN_TRANSIT --deliver--> DELIVERED
HELD --decline / hold expired--> AVAILABLE
CLAIMED/IN_TRANSIT --reroute: return to hub--> AVAILABLE (at hub)
IN_TRANSIT --reroute: new shelter--> IN_TRANSIT (new allocation)
```

Illegal transitions must fail a condition check. Partial deliveries split the bundle: create a new Bundle record for the leftover quantity inside the same transaction.

## 7. Data model

All tables on-demand billing.

| Table | Keys | Attributes |
|---|---|---|
| Locations | PK id | type (POINT/SHELTER/HUB), name, lat, lng, address |
| Bundles | PK bundleId; GSI1 pointId + status | itemType, size, qty, status, heldBy, holdUntil, offerId, allocationId, lastConfirmedAt, createdAt, simulated |
| Needs | PK shelterId, SK itemKey (blanket#adult) | qtyNeeded, qtyAllocated, qtyDelivered, deadline, updatedAt |
| Offers | PK offerId; GSI volunteerId + createdAt | bundleId, shelterId, itemKey, qty, score, reason, status (PENDING/ACCEPTED/DECLINED/EXPIRED), expiresAt |
| Allocations | PK allocationId; GSI shelterId + status | bundleId, itemKey, qty, volunteerId, pickupPointId, status (CLAIMED/IN_TRANSIT/DELIVERED/REROUTED/RETURNED) |
| Decisions | PK decisionId | allocationId, volunteerId, options[], taskToken, status (PENDING/DECIDED/TIMED_OUT), expiresAt, chosenOption |
| Events | PK entityId, SK ts#ulid; GSI ledger (PK constant ALL, SK ts) | type, actor, before, after, idempotencyKey |
| Idempotency | PK key | result, createdAt, ttl (cleanup only) |
| ShelterStats | PK shelterId, SK date | occupancy, deliveredByItemKey, simulated |

`itemType`: blanket or jacket. `size`: child, adult, xl, one-size. `itemKey` = `itemType#size`.

## 8. Matching score (spec)

Given a candidate (bundle at point P, shelter S, volunteer V):

```
unmet     = qtyNeeded - qtyAllocated
hoursLeft = max((deadline - now) / 3.6e6, 1)
urgency   = min(1, (unmet / hoursLeft) / 5), multiplied by 1.5 if cold-night mode is active for S
fit       = min(qty, unmet) / max(qty, unmet) for exact itemKey;
            0.5 * fit for same itemType with a different size; otherwise exclude
proximity = 1 / (1 + kmPointToShelter / 5) * 1 / (1 + kmVolunteerToPoint / 10)   (haversine)
fairness  = 1 + 0.5 * max(0, 1 - delivered7d(S) / max(avgDelivered7d, 1))
score     = urgency * fit * proximity * fairness
```

`reason`: a plain sentence naming the two or three strongest factors, e.g. "Shelter B: 3x more urgent than the next, 1.1 km closer."

Constants live in `/shared/scoring-constants.ts`.

## 9. Reroute workflow (spec)

Trigger: DynamoDB Stream on Needs (MODIFY) where new `qtyNeeded < qtyAllocated`.

1. `over = qtyAllocated - qtyNeeded`. Walk this shelter's allocations newest-first absorbing `over`.
2. Allocations that are HELD or CLAIMED (not yet picked up): quietly release and re-offer. No driver prompt.
3. Allocations that are IN_TRANSIT: start the Reroute Step Functions execution with `surplusQty = min(allocation.qty, over)`.
4. Compute 3 options: A another shelter with unmet need of the same itemKey (use the scoring function from the driver's current position); B return to the nearest hub; C driver chooses a shelter themself (requires count plus shelter id, flagged as MANUAL in the ledger). Recommend A if one exists within a sane distance, otherwise B.
5. Write a Decisions item with the task token (`waitForTaskToken`), timeout 90 seconds. On timeout, execute the recommended option.
6. Execute the choice in one transaction: split the allocation (deliver `qty - surplusQty` to the original shelter), update both shelters' needs, create or update the allocation or bundle, write Events.
7. The driver's app sees the pending decision via `GET /me/offers`, shows the card, reads it aloud, and accepts voice or tap.

## 10. Definition of done (for any task)

- Code compiles with `tsc --noEmit`, lint passes, tests you wrote pass.
- You ran the relevant test or script and report its output.
- New env vars are added to `.env.example` and the README.
- Ledger entry and 409 handling exist for every new mutation.
- No changes outside your owned folders.

## 11. How to work

- Plan first: list the files you will create or change and why, then wait for approval before large changes.
- Ask when something is ambiguous. Do not invent API shapes; use `/shared/contract.ts`.
- Small commits, one concern each. Do not refactor unrelated code.
- If a requirement conflicts with an invariant above, stop and say so.
- Never read `node_modules`, lockfiles or `dist`. Trim long command output (`| tail -n 30`).
