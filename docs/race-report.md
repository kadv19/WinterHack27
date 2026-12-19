# Stock Race Report

- Target: `local`
- Run ID: `race_local_mxtv3yua_3d555a`
- Started: 2026-12-19T03:33:19.522Z
- Duration: 3.65s
- Result: **PASS**
- Invariants: **HOLD**

| Scenario | Attempts | Successes | Conflicts | Expected | Result |
| --- | ---: | ---: | ---: | ---: | --- |
| Same bundle, 50 volunteers | 50 | 1 | 49 | 1 | PASS |
| Over-allocation, 20 x qty 5 vs need 30 | 20 | 6 | 14 | 6 | PASS |
| Accept race, 10 same key + 10 different keys | 20 | 10 | 10 | 10 | PASS |
| Hold expiry, retake after 1s | 4 | 3 | 1 | 3 | PASS |

## Invariants

- Exactly the expected number of offers succeeded.
- Bundle status, heldBy, offerId, and allocationId are consistent.
- Each need's qtyAllocated equals the sum of live offers and allocations.
- No bundle appears in two allocations.
- Every successful offer has exactly one OFFER_CREATED event.
