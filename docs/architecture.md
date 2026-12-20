# Architecture

## System Overview

```mermaid
graph TD
    subgraph Client [Frontend PWA / Mobile / Driver App]
        React[React + Vite + Tailwind PWA]
    end

    subgraph AWS [AWS Cloud ap-south-1]
        Cognito[Amazon Cognito User Pool & Groups]
        APIGW[API Gateway HTTP API + JWT Authorizer]
        
        subgraph Lambdas [Node.js 20 Lambda Handlers]
            Auth[Route Handlers]
            Parser[Parse Request Lambda]
            ColdNight[Cold Night Check Lambda]
            Freshness[Freshness Sweep Lambda]
            OfferHold[Offer & Hold Lambdas]
            Reroute[Reroute & Decision Lambdas]
        end

        subgraph SFN [Step Functions]
            HoldSFN[Offer Hold State Machine]
            RerouteSFN[Reroute Decision State Machine]
        end

        subgraph DDB [DynamoDB Tables (On-Demand)]
            Loc[Locations Table]
            Bundles[Bundles Table]
            Needs[Needs Table]
            Offers[Offers Table]
            Allocations[Allocations Table]
            Decisions[Decisions Table]
            Events[Events Ledger Table]
            Idem[Idempotency Table]
            Stats[ShelterStats Table]
        end

        subgraph Storage [S3 & AI]
            VoiceBucket[S3 Voice / Transcripts Bucket]
            Transcribe[Amazon Transcribe]
            Bedrock[Amazon Bedrock (Nova Micro)]
        end
    end

    React -->|HTTPS / JWT| APIGW
    APIGW -->|Authorizer| Cognito
    APIGW --> Auth
    Auth --> DDB
    Parser --> Bedrock
    Parser --> Transcribe
    Parser --> VoiceBucket
    OfferHold --> HoldSFN
    Reroute --> RerouteSFN
    ColdNight --> Loc
    Freshness --> Bundles
```

## Offer hold lifecycle

An offer is a time-bounded reservation of a bundle. Creating an offer atomically marks the offer `PENDING`, marks the bundle `HELD` with a `holdUntil` timestamp, and increments the need's `qtyAllocated`. A Step Functions execution provides the timer, while an EventBridge Scheduler sweep is the safety net. Correctness never depends on either timer: every mutation condition checks `holdUntil` and the expected status.

```mermaid
sequenceDiagram
    autonumber
    actor Volunteer
    participant API as API Lambda
    participant DDB as DynamoDB
    participant SFN as OfferHold State Machine
    participant Release as releaseHold Lambda
    participant Failed as holdReleaseFailed Lambda
    participant Scheduler as EventBridge Scheduler
    participant Sweep as sweepExpiredHolds Lambda

    Volunteer->>API: POST /offers (Idempotency-Key)
    API->>DDB: TransactWrite: Offer PENDING, Bundle HELD, holdUntil = now + HOLD_SECONDS, Need qtyAllocated += qty, OFFER_CREATED
    DDB-->>API: committed
    API->>SFN: StartExecution {offerId, holdSeconds}
    Note over API,SFN: Started after the transaction commits. A start failure is logged and recorded as HOLD_RELEASE_FAILED.
    SFN->>SFN: Wait $.holdSeconds

    alt Volunteer accepts before expiry
        Volunteer->>API: POST /offers/{offerId}/accept
        API->>DDB: TransactWrite (PENDING and holdUntil >= now): Offer ACCEPTED, Bundle CLAIMED, Allocation, OFFER_ACCEPTED
        DDB-->>API: committed
        API-->>Volunteer: accepted
        SFN->>Release: Invoke releaseHold {offerId}
        Release->>DDB: Conditional release (status must be PENDING)
        DDB-->>Release: offer is ACCEPTED
        Release-->>SFN: {released:false, reason:ALREADY_ACCEPTED}
    else Volunteer declines
        Volunteer->>API: POST /offers/{offerId}/decline
        API->>DDB: TransactWrite (PENDING): Offer DECLINED, Bundle AVAILABLE, Need qtyAllocated -= qty, OFFER_DECLINED
        DDB-->>API: committed
        API-->>Volunteer: declined
        SFN->>Release: Invoke releaseHold {offerId}
        Release->>DDB: Conditional release (status must be PENDING)
        DDB-->>Release: offer is DECLINED
        Release-->>SFN: {released:false, reason:ALREADY_RELEASED}
    else Hold expires
        SFN->>Release: Invoke releaseHold {offerId}
        Note over SFN,Release: Retry transient errors up to 3 attempts with exponential backoff.
        Release->>DDB: TransactWrite (PENDING): Offer EXPIRED, Bundle AVAILABLE, Need qtyAllocated -= qty, HOLD_EXPIRED
        DDB-->>Release: committed
        Release-->>SFN: {released:true, reason:RELEASED}
        Note over SFN,Failed: Unhandled failures are caught and sent to holdReleaseFailed, which writes HOLD_RELEASE_FAILED.
    end

    loop Every minute (safety net for missed or failed timers)
        Scheduler->>Sweep: Trigger
        Sweep->>DDB: Scan Bundles where status = HELD and holdUntil < now
        Sweep->>Release: Call the same domain releaseHold(offerId)
        Release->>DDB: Same idempotent conditional release
    end
```

## Reroute workflow

When a shelter lowers a need below what is already allocated, the Needs stream computes the over-allocation. `CLAIMED` allocations are released quietly; `IN_TRANSIT` allocations enter the Reroute state machine. The driver answers through `POST /reroute/{allocationId}/decision`, or the 90-second callback timeout applies the recommendation through `executeDefault`.

```mermaid
flowchart TD
    N[Needs stream MODIFY<br/>new qtyAllocated > qtyNeeded] --> O[needsChanged Lambda<br/>over = qtyAllocated - qtyNeeded]
    O -->|over <= 0| DONE[No-op]
    O -->|over > 0| W[Walk shelter allocations<br/>newest first, matching itemKey]
    W --> C{Allocation status}
    C -->|CLAIMED| R[TransactWrite:<br/>Allocation REROUTED<br/>Bundle AVAILABLE, clear allocationId<br/>Need qtyAllocated -= qty<br/>Event AUTO_RELEASED]
    C -->|IN_TRANSIT| S[StartExecution<br/>deterministic name per allocationId + needVersion<br/>input: allocationId, surplusQty, shelterId, itemKey]
    S --> CO[computeOptions Lambda<br/>rank other shelters from driver position<br/>A = best shelter, B = nearest hub, C = manual]
    CO --> CD[createDecision Lambda<br/>waitForTaskToken callback, 90s timeout<br/>Decisions: options, recommendation, taskToken, PENDING]
    CD -->|driver answers before timeout| SUB[POST /reroute/{allocationId}/decision<br/>auth + ownership + PENDING + not expired<br/>conditional update DECIDED, then SendTaskSuccess]
    CD -->|States.Timeout| DEF[executeDefault Lambda<br/>apply recommendation as TIMED_OUT<br/>Event DECISION_TIMEOUT_DEFAULT]
    SUB --> EX[executeDecision Lambda<br/>single TransactWriteItems]
    DEF -->|result passed through| EX[executeDecision Lambda<br/>single TransactWriteItems on driver path]
    EX --> SPLIT[Split original allocation and bundle<br/>original shelter keeps qty - surplusQty<br/>original Need qtyAllocated -= surplusQty]
    SPLIT --> OPT{Chosen option}
    OPT -->|A| A[New IN_TRANSIT allocation + bundle to shelter<br/>destination Need qtyAllocated += surplusQty<br/>condition: qtyAllocated + surplus <= qtyNeeded]
    A -->|condition fails| FALL[Automatic fallback to B<br/>record fallbackFrom A]
    A -->|committed| EV[Events: ALLOCATION_REROUTED, BUNDLE_CREATED,<br/>ALLOCATION_CREATED, REROUTE_EXECUTED]
    OPT -->|B| B[New AVAILABLE bundle at nearest hub<br/>surplus allocation part RETURNED<br/>Events: ALLOCATION_REROUTED, BUNDLE_CREATED,<br/>ALLOCATION_RETURNED, REROUTE_EXECUTED]
    OPT -->|C| C3[New IN_TRANSIT allocation to chosen shelter<br/>update Need or create Need with qtyNeeded = qty<br/>Event MANUAL_REROUTE + ALLOCATION_REROUTED<br/>+ REROUTE_EXECUTED]
    FALL --> B
    B --> IDEM[Idempotency record written in same transaction<br/>reroute-exec-{decisionId}]
    C3 --> IDEM
    EV --> IDEM
```

### Reroute invariants

- The original allocation and bundle are split so no bundle is ever referenced by two allocations.
- The original need's `qtyAllocated` is reduced by the surplus; option A/C destination need is increased by the same amount inside one transaction.
- `CLAIMED` allocations are released with a conditional transaction and an `AUTO_RELEASED` ledger event.
- Starting an execution is idempotent per `(allocationId, needVersion)` using a deterministic execution name; duplicate stream deliveries do not double-reroute.
- Option A falls back to option B if the destination need is filled or missing; the final `REROUTE_EXECUTED` event records `fallbackFrom: "A"`.
- The task token is stored on the Decisions item and stripped from all client-facing decisions, including `GET /me/offers`.
- Timeout execution sets the decision to `TIMED_OUT`, applies the recommended option through the shared execution domain transaction, and writes `DECISION_TIMEOUT_DEFAULT`; `executeDecision` then passes the result through as the terminal step.
- Replaying execution uses the `reroute-exec-{decisionId}` idempotency record, so a duplicate call returns the original result without moving stock twice.

## Forecast and scheduled jobs

- `GET /forecast?shelterId=` returns a 48-hour predicted need for each shelter/item using the last 14 days of `ShelterStats`, a clamped 3-day occupancy trend, and a cold multiplier from the Open-Meteo hourly forecast. History is labelled `simulated` and confidence is only `low` or `medium`.
- Weather responses are cached per location on the `Locations` item for 30 minutes (`weatherCache.fetchedAt`); an Open-Meteo failure falls back to `coldMultiplier = 1` and explains that in `why`.
- `coldNightCheck` runs hourly, toggles `Locations.coldNight` when the next-12-hour minimum is below 12°C, and writes `COLD_NIGHT_ON` / `COLD_NIGHT_OFF` in the same transaction as the location update.
- `freshnessSweep` runs hourly, finds bundles with `lastConfirmedAt` older than 2 hours, and writes one `RECOUNT_REQUESTED` event per bundle.
- `GET /stats/impact` aggregates delivered allocation quantities, distinct delivered shelters, `CONFLICT_PREVENTED`, `REROUTE_EXECUTED`, and `HOLD_EXPIRED` events.

## Invariants

- A hold is released at most once; concurrent `releaseHold` calls resolve through a conditional transaction, so `Need.qtyAllocated` is decremented once.
- `releaseHold` returns `{released:false}` for offers already `ACCEPTED`, `DECLINED`, or `EXPIRED`.
- A successful release emits `HOLD_EXPIRED`; an accepted or declined offer is never released by the timer.
- The timer execution input is `{offerId, holdSeconds}`, and `HOLD_SECONDS` is configurable (default 120 seconds).
- If the Step Functions execution cannot be started or fails, the offer still expires by timestamp because accept/decline/release conditions compare `holdUntil` with the current time.
