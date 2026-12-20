
> blanket-run@0.1.0 reroute:e2e
> tsx tests/reroute-e2e.ts

Blanket Run reroute e2e (local)
Scenario: Shelter A lowers its need while a volunteer is IN_TRANSIT.
Initial needs:

INITIAL
+------------+----------------+-----------+-----------+--------------+
| Shelter    | Item           | qtyNeeded | qtyAlloc  | qtyDelivered |
+------------+----------------+-----------+-----------+--------------+
| shelter-a  | blanket#adult  | 10        | 8         | 0            |
| shelter-b  | blanket#adult  | 6         | 1         | 0            |
+------------+----------------+-----------+-----------+--------------+

Shelter A lowered qtyNeeded to 5 (qtyAllocated=8).
Sending Needs stream MODIFY event to needsChanged...
needsChanged result: { processed: 1, released: 0, started: 1 }

Pending decision received:
{
  "decisionId": "decision-alloc-e2e-reroute-e2e-need-event",
  "allocationId": "alloc-e2e",
  "surplusQty": 3,
  "recommendation": "A",
  "expiresInSeconds": 90,
  "options": [
    {
      "id": "A",
      "kind": "SHELTER",
      "qty": 3,
      "shelterId": "shelter-b",
      "shelterName": "Shelter B",
      "distanceKm": 1.11,
      "etaMinutes": 3,
      "reason": "Shelter B: 5 needed in 24.0h, 1.1 km away."
    },
    {
      "id": "B",
      "kind": "HUB",
      "qty": 3,
      "hubId": "hub-1",
      "hubName": "Central Hub",
      "distanceKm": 2.22,
      "etaMinutes": 6,
      "reason": "Return to Central Hub, 2.2 km away."
    },
    {
      "id": "C",
      "kind": "MANUAL",
      "qty": 3,
      "reason": "Choose another shelter and quantity.",
      "requiresInput": [
        "shelterId",
        "qty"
      ]
    }
  ]
}

BEFORE (after need lowered, before decision)
+------------+----------------+-----------+-----------+--------------+
| Shelter    | Item           | qtyNeeded | qtyAlloc  | qtyDelivered |
+------------+----------------+-----------+-----------+--------------+
| shelter-a  | blanket#adult  | 5         | 8         | 0            |
| shelter-b  | blanket#adult  | 6         | 1         | 0            |
+------------+----------------+-----------+-----------+--------------+

POST /reroute/{allocationId}/decision -> option A
submitDecision status: 200
Execution result: {
  decisionId: 'decision-alloc-e2e-reroute-e2e-need-event',
  allocationId: 'alloc-e2e',
  option: 'A',
  newAllocationId: '01MA970W13QJGX42KZF9AWP4EK',
  newBundleId: '01MA970W13KQG6PC13TX9NT7VB'
}

AFTER (option A executed)
+------------+----------------+-----------+-----------+--------------+
| Shelter    | Item           | qtyNeeded | qtyAlloc  | qtyDelivered |
+------------+----------------+-----------+-----------+--------------+
| shelter-a  | blanket#adult  | 5         | 5         | 0            |
| shelter-b  | blanket#adult  | 6         | 4         | 0            |
+------------+----------------+-----------+-----------+--------------+

Ledger entries (newest first):
- ALLOCATION_REROUTED | entity=alloc-e2e | actor=vol-e2e
- REROUTE_EXECUTED | entity=alloc-e2e | actor=vol-e2e
- BUNDLE_CREATED | entity=01MA970W13KQG6PC13TX9NT7VB | actor=vol-e2e
- ALLOCATION_CREATED | entity=01MA970W13QJGX42KZF9AWP4EK | actor=vol-e2e
- REROUTE_DECISION_DECIDED | entity=decision-alloc-e2e-reroute-e2e-need-event | actor=vol-e2e
- REROUTE_DECISION_CREATED | entity=decision-alloc-e2e-reroute-e2e-need-event | actor=system
- NEED_UPDATED | entity=shelter-a#blanket#adult | actor=shelter-a
