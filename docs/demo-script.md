# Blanket Run — 3-minute split-screen demo script

**Total runtime: 3:00.** Two-device layout used throughout: **phone = Volunteer** (left half of
the recording) and **desktop = Admin** (right half). Designed to run end to end twice with only
the **Reset demo data** button between takes.

## Pre-flight (do once, before recording)

1. In `/web`, copy `.env.example` to `.env` and set:
   ```dotenv
   VITE_USE_MOCK=true
   VITE_DEMO=true
   ```
   Then `npm install && npm run dev -- --host` (or `npm run build && npm run preview -- --port 4173`).
2. Open **two windows in the same browser profile** (mock state is shared across tabs via
   `localStorage`; mock sign-in sessions are per-tab):
   - **Phone window** (412×915, e.g. DevTools device toolbar) → `http://localhost:5173/login`
     → click **Volunteer** → **Enter as Volunteer** → lands on `/volunteer`.
   - **Desktop window** (1440×900) → `http://localhost:5173/login` → click **Admin** →
     **Enter as Admin** → lands on `/admin`; click **Impact** in the header to open
     `/admin/impact`.
3. Check the layout: phone shows bottom nav (Home / Route) and a small floating **▸ Demo** button
   above it (tap it to expand the Demo driver panel; tap **Hide** to collapse again) with no
   horizontal scroll; desktop shows the top nav (Home / Impact / Ledger), the 4-column Impact
   counter grid, and the **Demo driver** panel expanded bottom-right (**Hide** collapses it if you
   do not want it in frame).
4. Optional: click **Not now** on the compact **Install Blanket Run** banner so it does not
   appear in the recording (the dismissal is remembered in `localStorage` for both windows).
5. Avoid the geolocation prompt during recording by using **Demo driver → Find offer** (calls
   `POST /offers/generate` at the seed center). The on-screen **Find me a pickup** button works
   too: allow location, or tap a collection point in the fallback sheet.
6. Live mode alternative: `VITE_USE_MOCK=false`, `VITE_API_URL=...`; sign in on two real devices
   with Cognito volunteer/admin accounts. The presenter panel filters its buttons by role
   (volunteer: Find offer / Accept / Pick up / Deliver / Apply reroute; admin: Reduce need).
   Live reroute needs the backend work listed in `docs/REQUESTS.md`.

## Timeline

### 0:00–0:15 (15s) — Hook + states

- **Frame:** split screen. Phone on the volunteer dashboard (**Ready to help? → Find me a
  pickup**). Desktop on **/admin/impact** with the four counters animating up and the summary
  paragraph below.
- **Say:** “Shelters ask over WhatsApp. Two volunteers chase the same bundle. A shelter's need
  changes while a driver is already on the road. Blanket Run is the dispatcher that heals
  itself — it detects, acts, escalates, acknowledges and closes the loop, with atomic stock.”
- **Show:** point at the four Impact counters: Items delivered, Shelters served, Double-claims
  prevented, Reroutes handled.

### 0:15–0:45 (30s) — Match + hold + accept (phone)

- **Phone:** tap **Find me a pickup** (or **Demo driver → Find offer**).
- **Show:** **Your next pickup** card appears: quantity/size, 2:00 countdown ring, From/To,
  approximate distance/ETA, and the “Why this match” sentence.
- **Say:** “The match score weighs urgency, size fit, proximity and fairness. The bundle is
  held for 120 seconds with a conditional transaction — nobody else can be offered it.”
- **Phone:** tap **Accept** on the card.
- **Show:** toast **Offer accepted**; **Active run** card appears with **Picked up / On the way /
  Delivered** steps, pickup/shelter markers and route on the map (map chunk lazy-loads here).
- **Say:** “Every stock change is one `TransactWriteItems` with condition expressions, a ledger
  event and an idempotency key in the same transaction.”

### 0:45–1:00 (15s) — Pickup (phone)

- **Phone:** tap **Picked up**.
- **Show:** status changes to IN_TRANSIT (step 2 active, toast **Picked up**); the pickup button
  disables and **Mark delivered** enables.
- **Say:** “No read-then-write. The hold can expire but logic never relies on TTL.”

### 1:00–1:30 (30s) — Mid-route change → voice decision card (phone + desktop)

- **Desktop admin:** in the expanded **Demo driver** panel tap **Reduce need** (on a phone-sized
  admin window, tap **▸ Demo** first).
  - It calls `PUT /needs/{shelterId}/{itemKey}` with a quantity below `qtyAllocated`; in live
    mode the Needs stream and in mock mode the mock backend creates the reroute decision.
- **Phone:** within ~2s the full-screen **Reroute decision** card appears:
  - Headline **Plan changed: {Shelter} needs fewer blankets**, badge **4 blankets affected**,
    90-second progress bar (“Auto-picks the recommended option in 90s”).
  - The prompt is read aloud (Polly if `VITE_POLLY_URL` is set, otherwise browser
    SpeechSynthesis; **Replay prompt** replays it, language toggle English / हिंदी).
  - Three options: **A — Take the extra 4 to {Shelter B}** (distance/ETA, **Recommended**),
    **B — Return to {Central Hub}**, **C — Deliver to another shelter you choose** (shelter +
    quantity form, flagged MANUAL in the ledger).
- **Phone:** answer by voice (say “yes” or “take them to …”; the heard transcript shows) **or**
  tap option **A** (tap fallback always works — mic unavailable simply hides the voice panel).
- **Say:** “If the driver is silent for 90 seconds, the recommended option executes
  automatically. Voice is the fast path; tap is always there.”
- **Show:** **Reroute confirmed** screen with the updated route map.

### 1:30–1:50 (20s) — Close the loop + ledger + impact

- **Phone:** tap **Continue**.
- **Show:** **Active run** now says **Deliver to: {Shelter B}**; still IN_TRANSIT.
- **Desktop admin:** click **Ledger** in the top nav; show the newest events
  **REROUTE_DECISION_CREATED** and **REROUTE_DECISION_DECIDED** with actor/time. Raw JSON
  disclosure is hidden in demo mode.
- **Desktop admin:** click **Impact**; **Reroutes handled** has incremented by 1 (e.g., 1 → 2).
- **Say:** “One transaction splits the allocation — original shelter gets qty minus surplus,
  new shelter gets the surplus, both needs update, events are append-only.”

### 1:50–2:20 (30s) — Deliver + Impact page (phone + desktop)

- **Phone:** tap **Mark delivered**.
- **Show:** **Thank you / Delivery recorded** card with “Items delivered today / Shelters helped
  today” and **Find another pickup** / **Back to idle** buttons.
- **Desktop admin:** **Items delivered** counts up (+10), **Shelters served** and the summary
  paragraph update (cross-tab refresh; also polls every 15s).
- **Say:** “The Impact page is live from the ledger — count-up counters, a plain-language
  summary, and loading, empty and error states with retry. No fabricated numbers.”

### 2:20–2:45 (25s) — Guardrails, conflicts, resilience

- **Desktop admin:** back to **Ledger** briefly to point at **CONFLICT_PREVENTED** entries;
  back to **Impact** showing **Double-claims prevented**.
- **Say:** “When a conditional write fails — a stale hold, a need updated elsewhere, a bundle
  re-counted — the API returns 409 with fresh state and a suggested next offer. The phone shows
  **Just claimed by someone else** with a next-match countdown and **Accept next match**; it
  never 500s.”
- **Phone (optional):** in DevTools toggle **Offline** to show the global amber banner
  “You're offline. Showing the latest data available on this device.”; toggle back online.
- **Say:** “It's an installable PWA — manifest, offline shell, install prompt, favicon and app
  name — and every screen has loading, empty and error states.”

### 2:45–3:00 (15s) — Close + reset

- **Frame:** split screen. Phone done screen on the left; desktop **Impact** counters and
  summary on the right.
- **Say:** “Blanket Run — the dispatcher that heals itself.”
- **Reset between takes (not recorded):** on the desktop window click **Demo driver → Reset demo
  data** (on a phone-sized admin window tap **▸ Demo** first; mock only). This clears the shared
  mock state, resets reroute history, and both windows refresh to baseline counters. On the
  phone tap **Back to idle** if the done screen is showing, then repeat from 0:15 — no manual
  fixes needed.

## Two-run verification checklist

Run the timeline above twice back to back and confirm each time:

- [ ] Phone: idle → offer → Accept → Picked up → Reroute card → option A (or voice) → Continue →
      Mark delivered → done screen.
- [ ] Desktop: Impact counters increment (reroutes +1, items delivered +10) and summary text
      updates; Ledger shows `REROUTE_DECISION_CREATED`, `REROUTE_DECISION_DECIDED`,
      `ALLOCATION_DELIVERED`.
- [ ] Phone viewport 412×915: no horizontal scrolling; bottom nav and Demo driver panel do not
      cover the primary Accept / Picked up / Mark delivered buttons; decision card options are
      full-width and tappable (≥44px).
- [ ] Desktop 1440×900: top nav shows Home / Impact / Ledger; Impact grid is 4 columns; no
      bottom nav.
- [ ] Demo mode hides debug controls (Demo controls card, 409 toggles, ledger JSON, mock
      reroute panel) and type is visibly larger.
- [ ] After **Reset demo data**, the second run starts from the same clean state with zero
      manual fixes.
