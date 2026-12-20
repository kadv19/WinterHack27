import type { TourStep } from "../components/GuidedTour";

export type TourRole = "shelter" | "volunteer" | "lead" | "admin";

/**
 * Step content per role. `targets` are data-tour ids on the real screen; several ids are
 * highlighted together as one block. Steps without a path run on the role's home screen.
 * `whenMissing` explains features that only exist in some states (an offer, a reroute).
 */
export const TOUR_STEPS: Record<TourRole, TourStep[]> = {
  shelter: [
    {
      id: "welcome",
      title: "Welcome, shelter team",
      body: "Tell us what you need and we match it with volunteers and stock nearby. This quick tour shows the four things you will use.",
    },
    {
      id: "request",
      targets: ["quick-request-input", "voice-record"],
      title: "Ask in your own words",
      body: "Type what you need, or hold the mic and speak in English or Hindi. For example: “30 people arriving tonight, mostly kids.”",
    },
    {
      id: "understand",
      targets: ["parse-request"],
      title: "Check what we understood",
      body: "Understand request turns your words into items and quantities. You see what was understood and what was assumed, and nothing is sent until you confirm.",
    },
    {
      id: "needs",
      targets: ["needs-stepper", "needs-update"],
      title: "Change a need anytime",
      body: "Set the quantity you need and press Update. If you lower it while a driver is on the way, their app offers a re-route right away.",
    },
    {
      id: "forecast",
      targets: ["forecast", "preposition"],
      title: "See what is coming",
      body: "The forecast estimates the next cold period and explains why (this demo uses simulated history). Pre-position suggests moving stock closer ahead of time. It is only a suggestion; nothing changes until a person acts.",
    },
  ],
  volunteer: [
    {
      id: "welcome",
      title: "Welcome, volunteer",
      body: "Get a pickup that does the most good, carry it, and tell us when it is delivered. Here is how it works.",
    },
    {
      id: "map",
      targets: ["route-map"],
      title: "Your route on the map",
      body: "Road routes and distances to the pickup and the shelter. The legend explains every marker.",
      whenMissing: "The route appears once you have an offer or an active delivery.",
    },
    {
      id: "offer",
      targets: ["offer-card"],
      title: "An offer, held for you",
      body: "Accept to claim it, or Decline to pass it on. The offer is held for 120 seconds; if the timer runs out, the next volunteer gets it. No bundle can be claimed twice.",
      whenMissing: "Offers appear here after you ask for a pickup.",
    },
    {
      id: "status",
      targets: ["status-steps"],
      title: "Track the delivery",
      body: "Mark Picked up, then Delivered. Each step updates the shelter's view and our stock count.",
      whenMissing: "These steps appear after you accept an offer.",
    },
    {
      id: "reroute",
      targets: ["reroute-card"],
      title: "When plans change",
      body: "If a shelter no longer needs what you carry, you get three options: A, take it to another shelter in need; B, return it to the hub; C, choose a shelter yourself. Answer by voice or tap. If you do not, the recommended option runs after 90 seconds.",
      whenMissing: "This card only appears when a shelter lowers its need while you are on the way.",
    },
  ],
  lead: [
    {
      id: "welcome",
      title: "Welcome, collection lead",
      body: "Log what arrives, keep counts fresh, and keep stock honest. A quick look around.",
    },
    {
      id: "cold-night",
      targets: ["cold-night"],
      title: "Cold-night alert and forecast",
      body: "Shows which shelters expect a cold night and how much they may need, so you can prepare bundles early.",
    },
    {
      id: "bundle-create",
      targets: ["bundle-create"],
      title: "Log a bundle",
      body: "Add each new lot with its item, size and quantity. It becomes available to volunteers straight away.",
    },
    {
      id: "bundle-controls",
      targets: ["bundle-controls"],
      title: "Confirm and dispatch",
      body: "Re-confirm counts to keep stock fresh. Held and claimed bundles show their status, so nothing is promised twice.",
    },
  ],
  admin: [
    {
      id: "welcome",
      title: "Welcome, admin",
      body: "See the impact, audit every change, and watch deliveries as they happen.",
    },
    {
      id: "impact",
      path: "/admin/impact",
      targets: ["impact-stats", "impact-summary"],
      title: "Impact at a glance",
      body: "Items delivered, shelters served, double-claims prevented and re-routes handled. The summary is written from those numbers, and its label says whether it was AI-written or from a template.",
    },
    {
      id: "ledger",
      path: "/admin/ledger",
      targets: ["ledger"],
      title: "Every change, on record",
      body: "Each stock change is written to an append-only ledger in the same transaction, so you can see who did what and when.",
    },
  ],
};
