import type { ImpactStats } from "@shared/contract";

export function impactSummary(stats: ImpactStats): string {
  const provided = stats.summary?.trim();
  if (provided) return provided;
  if (stats.itemsDelivered === 0 && stats.sheltersServed === 0) {
    return "No deliveries recorded yet. Counters update as offers are accepted, delivered, and rerouted.";
  }
  const shelters = stats.sheltersServed === 1 ? "shelter" : "shelters";
  const reroutes = stats.reroutesHandled === 1 ? "reroute" : "reroutes";
  return `${stats.itemsDelivered} items delivered to ${stats.sheltersServed} ${shelters}. ${stats.conflictsPrevented} double-claims prevented and ${stats.reroutesHandled} ${reroutes} handled — fewer wasted trips, faster cold-night coverage.`;
}

export function impactHasActivity(stats: ImpactStats): boolean {
  return (
    stats.itemsDelivered > 0 ||
    stats.sheltersServed > 0 ||
    stats.conflictsPrevented > 0 ||
    stats.reroutesHandled > 0
  );
}
