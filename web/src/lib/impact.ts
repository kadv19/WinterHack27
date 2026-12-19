export interface ImpactSummary {
  itemsDelivered: number;
  shelterIds: string[];
}

const KEY = "blanket_run_impact_v1";

function empty(): ImpactSummary {
  return { itemsDelivered: 0, shelterIds: [] };
}

export function getImpact(): ImpactSummary {
  try {
    const raw = sessionStorage.getItem(KEY);
    if (!raw) return empty();
    const parsed = JSON.parse(raw) as Partial<ImpactSummary>;
    return {
      itemsDelivered: Math.max(0, Math.floor(Number(parsed.itemsDelivered) || 0)),
      shelterIds: Array.isArray(parsed.shelterIds)
        ? parsed.shelterIds.filter((id): id is string => typeof id === "string")
        : [],
    };
  } catch {
    return empty();
  }
}

export function recordDelivery(shelterId: string, qty: number): ImpactSummary {
  const prev = getImpact();
  const next: ImpactSummary = {
    itemsDelivered: prev.itemsDelivered + Math.max(0, Math.floor(qty)),
    shelterIds: prev.shelterIds.includes(shelterId)
      ? prev.shelterIds
      : [...prev.shelterIds, shelterId],
  };
  try {
    sessionStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    // ignore storage failures
  }
  return next;
}
