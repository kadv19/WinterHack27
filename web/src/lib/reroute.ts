import {
  parseItemKey,
  type Decision,
  type DecisionOption,
  type DecisionOptionId,
  type Locale,
} from "@shared/contract";
import { t, itemWordFromKey } from "../i18n";
import { findLocation, getHubs, shortLocationId } from "./locations";

export function optionQty(decision: Decision, option: DecisionOption): number {
  return option.qty ?? decision.surplusQty;
}

export function optionShelterName(option: DecisionOption): string {
  if (option.shelterName) return option.shelterName;
  if (option.shelterId) {
    return findLocation(option.shelterId)?.name ?? `Shelter ${shortLocationId(option.shelterId)}`;
  }
  return "Shelter";
}

export function optionHubName(option: DecisionOption): string {
  if (option.hubName) return option.hubName;
  if (option.hubId) {
    return findLocation(option.hubId)?.name ?? `Hub ${shortLocationId(option.hubId)}`;
  }
  return getHubs()[0]?.name ?? "Central Hub";
}

export function formatKm(km: number): string {
  const rounded = Math.round(km * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

export function formatDistanceEta(locale: Locale, option: DecisionOption): string | null {
  const hasDistance = typeof option.distanceKm === "number" && Number.isFinite(option.distanceKm);
  const hasEta = typeof option.etaMinutes === "number" && Number.isFinite(option.etaMinutes);
  if (hasDistance && hasEta) {
    return t(locale, "distanceEta", {
      distanceKm: formatKm(option.distanceKm!),
      etaMinutes: Math.round(option.etaMinutes!),
    });
  }
  if (hasDistance) return t(locale, "distanceOnly", { distanceKm: formatKm(option.distanceKm!) });
  if (hasEta) return t(locale, "etaOnly", { etaMinutes: Math.round(option.etaMinutes!) });
  return null;
}

export function findOption(decision: Decision, id: DecisionOptionId): DecisionOption | undefined {
  return decision.options.find((o) => o.id === id);
}

export function originalShelterName(decision: Decision): string {
  return findLocation(decision.shelterId)?.name ?? `Shelter ${shortLocationId(decision.shelterId)}`;
}

export function optionTitle(locale: Locale, decision: Decision, option: DecisionOption): string {
  const qty = optionQty(decision, option);
  if (option.kind === "SHELTER") {
    return t(locale, "optionA", { qty, shelterName: optionShelterName(option) });
  }
  if (option.kind === "HUB") {
    return t(locale, "optionB", { hubName: optionHubName(option) });
  }
  return t(locale, "optionC");
}

/** Destination id for the updated route shown on the map. */
export function optionDestinationId(
  option: DecisionOption,
  chosenShelterId?: string,
): string | undefined {
  if (option.kind === "HUB") return option.hubId ?? getHubs()[0]?.id;
  if (option.kind === "SHELTER") return option.shelterId;
  return chosenShelterId;
}

export function optionDestinationName(
  option: DecisionOption,
  chosenShelterId?: string,
): string {
  if (option.kind === "HUB") return optionHubName(option);
  if (option.kind === "SHELTER") return optionShelterName(option);
  if (chosenShelterId) {
    return findLocation(chosenShelterId)?.name ?? `Shelter ${shortLocationId(chosenShelterId)}`;
  }
  return optionShelterName(option);
}

export function buildSpokenPrompt(locale: Locale, decision: Decision): string {
  const origin = originalShelterName(decision);
  const qty = decision.surplusQty;
  const itemPlural = itemWordFromKey(locale, decision.itemKey, qty);
  const recommended = findOption(decision, decision.recommendation) ?? decision.options[0];
  if (!recommended) {
    return t(locale, "voicePromptC", { origin, qty, itemPlural });
  }
  if (recommended.kind === "HUB") {
    return t(locale, "voicePromptB", {
      origin,
      qty,
      itemPlural,
      dest: optionHubName(recommended),
    });
  }
  if (recommended.kind === "SHELTER") {
    const dest = optionShelterName(recommended);
    const hasDistance =
      typeof recommended.distanceKm === "number" && Number.isFinite(recommended.distanceKm);
    if (hasDistance) {
      return t(locale, "voicePromptA", {
        origin,
        qty,
        itemPlural,
        dest,
        distanceKm: formatKm(recommended.distanceKm!),
      });
    }
    return t(locale, "voicePromptANoDistance", { origin, qty, itemPlural, dest });
  }
  return t(locale, "voicePromptC", { origin, qty, itemPlural });
}

export function parsedItemWord(locale: Locale, itemKey: string, qty: number): string {
  const parsed = parseItemKey(itemKey);
  if (!parsed) return itemKey;
  return itemWordFromKey(locale, parsed.itemType, qty);
}
