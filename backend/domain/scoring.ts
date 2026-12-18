import {
  itemKey,
  parseItemKey,
  type Bundle,
  type Location,
  type Need,
  type ScoreFactors,
} from "../../shared/contract";
import {
  COLD_NIGHT_BOOST,
  FAIRNESS_WEIGHT,
  PROXIMITY_POINT_TO_SHELTER_KM,
  PROXIMITY_VOLUNTEER_TO_POINT_KM,
  URGENCY_SCALE,
} from "../../shared/scoring-constants";
import { haversineKm, type Coordinates } from "./geo";

export { haversineKm };
export type { Coordinates };

const HOUR_MS = 3_600_000;

export interface UrgencyInput {
  readonly unmet: number;
  readonly deadline: number;
  readonly now: number;
  readonly coldNight?: boolean;
}

export interface FitInput {
  readonly bundleItemKey: string;
  readonly needItemKey: string;
  readonly bundleQty: number;
  readonly unmet: number;
}

export interface ProximityInput {
  readonly pointToShelterKm: number;
  readonly volunteerToPointKm: number;
}

export interface FairnessInput {
  readonly delivered7d: number;
  readonly avgDelivered7d: number;
}

export interface ScoreCandidateContext {
  readonly bundle: Bundle;
  readonly need: Need;
  readonly shelter: Location;
  readonly point: Location;
  readonly volunteer: Coordinates;
  readonly delivered7d: number;
  readonly avgDelivered7d: number;
  readonly now: number;
}

export interface ScoreCandidateResult {
  readonly score: number;
  readonly factors: ScoreFactors;
  readonly reason: string;
  readonly pointToShelterKm: number;
  readonly volunteerToPointKm: number;
  readonly unmet: number;
  readonly hoursLeft: number;
}

export function urgency(input: UrgencyInput): number {
  const unmet = Math.max(0, input.unmet);
  const hoursLeft = Math.max((input.deadline - input.now) / HOUR_MS, 1);
  const base = Math.min(1, unmet / hoursLeft / URGENCY_SCALE);
  return base * (input.coldNight === true ? COLD_NIGHT_BOOST : 1);
}

export function fit(input: FitInput): number {
  const bundleKey = parseItemKey(input.bundleItemKey);
  const needKey = parseItemKey(input.needItemKey);
  if (
    bundleKey === null ||
    needKey === null ||
    bundleKey.itemType !== needKey.itemType
  ) {
    return 0;
  }
  const bundleQty = Math.max(0, input.bundleQty);
  const unmet = Math.max(0, input.unmet);
  const denominator = Math.max(bundleQty, unmet);
  if (denominator === 0) {
    return 0;
  }
  const base = Math.min(bundleQty, unmet) / denominator;
  return input.bundleItemKey === input.needItemKey ? base : base * 0.5;
}

export function proximity(input: ProximityInput): number {
  const pointToShelterKm = Math.max(0, input.pointToShelterKm);
  const volunteerToPointKm = Math.max(0, input.volunteerToPointKm);
  return (
    (1 / (1 + pointToShelterKm / PROXIMITY_POINT_TO_SHELTER_KM)) *
    (1 / (1 + volunteerToPointKm / PROXIMITY_VOLUNTEER_TO_POINT_KM))
  );
}

export function fairness(input: FairnessInput): number {
  const delivered7d = Math.max(0, input.delivered7d);
  const avgDelivered7d = Math.max(0, input.avgDelivered7d);
  return (
    1 +
    FAIRNESS_WEIGHT *
      Math.max(0, 1 - delivered7d / Math.max(avgDelivered7d, 1))
  );
}

export function score(factors: ScoreFactors): number {
  return (
    factors.urgency *
    factors.fit *
    factors.proximity *
    factors.fairness
  );
}

function buildReason(input: {
  readonly shelterName: string;
  readonly unmet: number;
  readonly hoursLeft: number;
  readonly urgency: number;
  readonly exact: boolean;
  readonly coldNight: boolean;
  readonly pointToShelterKm: number;
  readonly fairness: number;
}): string {
  const urgencyLabel =
    input.urgency >= 0.6
      ? "high urgency"
      : input.urgency >= 0.25
        ? "moderate urgency"
        : "lower urgency";
  const details = [
    `${urgencyLabel} (${input.unmet} needed in ${input.hoursLeft.toFixed(1)}h)`,
    input.exact ? "exact item and size match" : "same item type, different size",
    `${input.pointToShelterKm.toFixed(1)} km from the pickup point`,
  ];
  if (input.coldNight) {
    details.push("cold-night boost");
  }
  if (input.fairness > 1.05) {
    details.push("recently under-served");
  }
  return `${input.shelterName}: ${details.join(", ")}.`;
}

export function scoreCandidate(
  context: ScoreCandidateContext,
): ScoreCandidateResult {
  const unmet = Math.max(
    0,
    context.need.qtyNeeded - context.need.qtyAllocated,
  );
  const hoursLeft = Math.max(
    (context.need.deadline - context.now) / HOUR_MS,
    1,
  );
  const pointToShelterKm = haversineKm(context.point, context.shelter);
  const volunteerToPointKm = haversineKm(
    context.volunteer,
    context.point,
  );
  const coldNight = context.shelter.coldNight === true;
  const bundleItemKey = itemKey(
    context.bundle.itemType,
    context.bundle.size,
  );
  const factors: ScoreFactors = {
    urgency: urgency({
      unmet,
      deadline: context.need.deadline,
      now: context.now,
      coldNight,
    }),
    fit: fit({
      bundleItemKey,
      needItemKey: context.need.itemKey,
      bundleQty: context.bundle.qty,
      unmet,
    }),
    proximity: proximity({
      pointToShelterKm,
      volunteerToPointKm,
    }),
    fairness: fairness({
      delivered7d: context.delivered7d,
      avgDelivered7d: context.avgDelivered7d,
    }),
  };
  return {
    score: score(factors),
    factors,
    reason: buildReason({
      shelterName: context.shelter.name,
      unmet,
      hoursLeft,
      urgency: factors.urgency,
      exact: bundleItemKey === context.need.itemKey,
      coldNight,
      pointToShelterKm,
      fairness: factors.fairness,
    }),
    pointToShelterKm,
    volunteerToPointKm,
    unmet,
    hoursLeft,
  };
}
