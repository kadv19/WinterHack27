# /shared — contract, constants, fixtures

Single source of truth for shapes exchanged between `/backend` (Person A) and `/web` + `/ai` (Person B). No business logic, no AWS imports, no runtime dependencies besides `zod`.

## Files

- `contract.ts` — zod schemas, inferred TypeScript types, enums, `itemKey`, error body, API route table.
- `scoring-constants.ts` — every scoring, hold, reroute, forecast and freshness constant. Import from here; do not hardcode numbers.
- `fixtures.ts` — deterministic seed data built with a seeded PRNG (mulberry32) and deterministic ULIDs.
- `contract.test.ts` — validates every fixture through its schema and checks consistency.

## Types in plain language

- **Location** — a physical place: a collection `POINT`, the `HUB`, or a `SHELTER`. Shelters carry `coldNight` (default `false`). `id` is the PK.
- **Bundle** — a counted lot of one item type and size at a collection point (e.g. 30 adult-M blankets). `status` moves `AVAILABLE → HELD → CLAIMED → IN_TRANSIT → DELIVERED`. `heldBy`, `holdUntil`, `offerId`, `allocationId` exist only while relevant. `lastConfirmedAt` drives freshness; `simulated: true` marks seed data.
- **Need** — a shelter's request for one `itemKey` (`itemType#size`). `qtyNeeded`, `qtyAllocated`, `qtyDelivered`, `deadline`, `updatedAt`. PK is `shelterId`, SK is `itemKey`.
- **Offer** — a time-limited proposal to one volunteer to carry `qty` of `itemKey` from a bundle to a shelter. `status`: `PENDING | ACCEPTED | DECLINED | EXPIRED`. `expiresAt` is the hold deadline. `reason` is the plain-language explanation; `factors` are the scoring inputs when present.
- **Allocation** — an accepted offer: volunteer X carries `qty` of bundle Y to shelter Z. `status`: `CLAIMED | IN_TRANSIT | DELIVERED | REROUTED | RETURNED`. `qty` may become `0` after a full reroute split.
- **Decision** — the 3-option card shown to a driver during a reroute. `options` always has exactly three entries (`A` another shelter, `B` nearest hub, `C` manual choice); `recommendation` is `A | B | C`; `status`: `PENDING | DECIDED | TIMED_OUT`. `surplusQty` is the affected quantity. `taskToken` is **never** sent to clients — the stored item uses `StoredDecisionSchema`, API responses use `DecisionSchema`.
- **DecisionOption** — one card option: `id` (`A|B|C`), `kind` (`SHELTER|HUB|MANUAL`), optional `shelterId`/`shelterName`/`hubId`/`hubName`, `qty`, `distanceKm`, `etaMinutes`, `reason`. Option `C` has `requiresInput: ["shelterId","qty"]` and no preset location.
- **Event** — append-only ledger entry. PK `entityId`, SK `ts#ulid`; `id` is the event ULID, `ledgerPk` is always `"ALL"`, GSI sort key is `ts`. `type` is one of `KNOWN_EVENT_TYPES` (kept as a string so new types do not break clients; add new ones to the list). `actor` is a userId or `"system"`. `before`/`after` are JSON snapshots.
- **ShelterStat** — one day of simulated history for a shelter: `date` (`YYYY-MM-DD`), `occupancy` (0–100), `deliveredByItemKey` (`itemKey → qty`), `simulated`.
- **ForecastItem** — 48-hour prediction for a shelter + `itemKey`: `predictedQty`, `factors { base, occupancyTrend, coldMultiplier }`, plain-language `why`, `confidence: "low" | "medium"` (never high), `simulated`, optional `prePosition` suggestion (`text` is the display string; never mutates stock).
- **ParsedRequest** — result of `POST /requests/parse`: `status: "ok" | "needs_confirmation"`, `parsed { items: [{ itemType, size, qty, deadlineHours }], confidence }`, `assumptions`, optional `locale`. The model output is untrusted and must always be shown to the user for confirmation.
- **ApiError** — every non-2xx body: `{ error, code, fresh?, suggestion? }`. For `409`, `fresh` is the current contested state and `suggestion` the next best alternative. Conflicts must never return `500`.

Enums are exported as `const` arrays (`ITEM_TYPES`, `SIZES`, `BUNDLE_STATUSES`, `OFFER_STATUSES`, `ALLOCATION_STATUSES`, `DECISION_STATUSES`, `ROLES`, `LOCATION_TYPES`, `DECISION_OPTION_IDS`, `LOCALES`, ...) plus matching zod schemas (`ItemTypeSchema`, ...) and union types (`ItemType`, `Size`, `Role`, ...).

## Helpers

- `itemKey(itemType, size)` → `"blanket#adult"`.
- `parseItemKey(key)` → `{ itemType, size } | null`.
- `ItemKeySchema` validates the `itemType#size` shape.
- `IDEMPOTENCY_HEADER = "Idempotency-Key"`; `IDEMPOTENT_REPLAY_HEADER = "Idempotent-Replay"`.
- `API_ROUTES` — every route as a typed const: `name` (also the `/backend/handlers/<name>.ts` file stem), `method`, `path`, `allowedRoles`, optional `request` and `query` schemas, `response` schema, `errors`, `idempotent`, optional `notes`. `RouteName` is the union of keys.

List responses: `GET /bundles` → `{ bundles }`, `GET /needs` → `{ needs }`, `GET /ledger` → `{ events, nextCursor }`, `GET /me/offers` → `{ offers, allocations, pendingDecisions }`, `GET /forecast` → `ForecastItem[]`, `GET /stats/impact` → `ImpactStats`. All non-GET routes accept `Idempotency-Key`; every mutating route returns `409` with `fresh` + `suggestion` when a condition fails.

## Fixtures

`buildFixtures({ centerLat, centerLng, now?, seed? })` is pure and deterministic: same inputs → identical output. It generates, centered on the given coordinates with 1–6 km jitter: 3 `POINT`s, 1 `HUB`, 4 `SHELTER`s, 20 `AVAILABLE` bundles across both item types and all four sizes, 4 needs per shelter (deadlines 3–30 hours after `now`), and 56 days (8 weeks) of `ShelterStat` per shelter with occupancy trending up slightly and a cold-snap spike in the last 10 days. Every generated item carries `simulated: true`.

`loadFixtures(now?)` reads `SEED_CENTER_LAT` and `SEED_CENTER_LNG` and throws a clear error in Node if either is missing or non-numeric. The exported `fixtures` object is `loadFixtures()` evaluated at import time, so **Node code must set those env vars before importing it** (the vitest config does). In a browser (`process` undefined) `loadFixtures` falls back to `BROWSER_FALLBACK_CENTER` so mock mode works without configuration; pass an explicit center via `buildFixtures` if you need a different one.

## The 9 invariants (from AGENTS.md §5)

1. **Atomic stock changes.** Every mutation that changes stock, a hold, an allocation or a need uses a single `TransactWriteItems` with `ConditionExpression`s. Never read-then-write.
2. **Ledger.** Every mutation writes an `Events` entry inside the same transaction.
3. **Idempotency.** Every mutating endpoint accepts an `Idempotency-Key` header. Store the key item in the same transaction (`attribute_not_exists`); on a duplicate return the stored result.
4. **Conflicts are normal.** `TransactionCanceledException` with `ConditionalCheckFailed` maps to HTTP `409` with a body containing the fresh state and a suggested alternative. Never `500`.
5. **No TTL for logic.** Holds and claims expire by comparing `holdUntil` / `expiresAt` to `Date.now()` in conditions. DynamoDB TTL is for cleanup only.
6. **Protected invariant.** For every need, `qtyAllocated <= qtyNeeded` at all times except during a reroute (when it is reduced), and no bundle is ever in two allocations.
7. **LLM output is untrusted.** Validate with zod, ground it in the item catalog, and never let a model call mutate stock directly. Low confidence means ask the user to confirm.
8. **Role checks in every Lambda.** A volunteer can only act on their own offers and allocations.
9. **Graceful degradation.** Voice and AI always have a tap fallback and a "needs confirmation" state.

## Commands

```bash
npm install
npx tsc --noEmit -p shared
npm run test:shared
```
