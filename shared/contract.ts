import { z } from "zod";

export const ITEM_TYPES = ["blanket", "jacket"] as const;
export type ItemType = (typeof ITEM_TYPES)[number];
export const ItemTypeSchema = z.enum(ITEM_TYPES);

export const SIZES = ["child", "adult", "xl", "one-size"] as const;
export type Size = (typeof SIZES)[number];
export const SizeSchema = z.enum(SIZES);

export const BUNDLE_STATUSES = [
  "AVAILABLE",
  "HELD",
  "CLAIMED",
  "IN_TRANSIT",
  "DELIVERED",
] as const;
export type BundleStatus = (typeof BUNDLE_STATUSES)[number];
export const BundleStatusSchema = z.enum(BUNDLE_STATUSES);

export const OFFER_STATUSES = [
  "PENDING",
  "ACCEPTED",
  "DECLINED",
  "EXPIRED",
] as const;
export type OfferStatus = (typeof OFFER_STATUSES)[number];
export const OfferStatusSchema = z.enum(OFFER_STATUSES);

export const ALLOCATION_STATUSES = [
  "CLAIMED",
  "IN_TRANSIT",
  "DELIVERED",
  "REROUTED",
  "RETURNED",
] as const;
export type AllocationStatus = (typeof ALLOCATION_STATUSES)[number];
export const AllocationStatusSchema = z.enum(ALLOCATION_STATUSES);

export const DECISION_STATUSES = ["PENDING", "DECIDED", "TIMED_OUT"] as const;
export type DecisionStatus = (typeof DECISION_STATUSES)[number];
export const DecisionStatusSchema = z.enum(DECISION_STATUSES);

export const ROLES = ["shelter", "volunteer", "lead", "admin"] as const;
export type Role = (typeof ROLES)[number];
export const RoleSchema = z.enum(ROLES);

export const LOCATION_TYPES = ["POINT", "SHELTER", "HUB"] as const;
export type LocationType = (typeof LOCATION_TYPES)[number];
export const LocationTypeSchema = z.enum(LOCATION_TYPES);

export const DECISION_OPTION_IDS = ["A", "B", "C"] as const;
export type DecisionOptionId = (typeof DECISION_OPTION_IDS)[number];
export const DecisionOptionIdSchema = z.enum(DECISION_OPTION_IDS);

export const DECISION_OPTION_KINDS = ["SHELTER", "HUB", "MANUAL"] as const;
export type DecisionOptionKind = (typeof DECISION_OPTION_KINDS)[number];
export const DecisionOptionKindSchema = z.enum(DECISION_OPTION_KINDS);

export const DECISION_REQUIRED_INPUTS = ["shelterId", "qty"] as const;
export type DecisionRequiredInput = (typeof DECISION_REQUIRED_INPUTS)[number];
export const DecisionRequiredInputSchema = z.enum(DECISION_REQUIRED_INPUTS);

export const LOCALES = ["en-IN", "hi-IN"] as const;
export type Locale = (typeof LOCALES)[number];
export const LocaleSchema = z.enum(LOCALES);

export const PARSE_STATUSES = ["ok", "needs_confirmation"] as const;
export type ParseStatus = (typeof PARSE_STATUSES)[number];
export const ParseStatusSchema = z.enum(PARSE_STATUSES);

export const PARSER_MODES = ["rules", "bedrock", "auto"] as const;
export type ParserMode = (typeof PARSER_MODES)[number];
export const ParserModeSchema = z.enum(PARSER_MODES);

export const PARSER_KINDS = ["rules", "bedrock"] as const;
export type ParserKind = (typeof PARSER_KINDS)[number];
export const ParserKindSchema = z.enum(PARSER_KINDS);

export const FORECAST_CONFIDENCES = ["low", "medium"] as const;
export type ForecastConfidence = (typeof FORECAST_CONFIDENCES)[number];
export const ForecastConfidenceSchema = z.enum(FORECAST_CONFIDENCES);

export const IDEMPOTENCY_HEADER = "Idempotency-Key";
export const IDEMPOTENT_REPLAY_HEADER = "Idempotent-Replay";

export function itemKey(itemType: ItemType, size: Size): string {
  return `${itemType}#${size}`;
}

export function parseItemKey(
  key: string,
): { itemType: ItemType; size: Size } | null {
  const parts = key.split("#");
  if (parts.length !== 2) return null;
  const [rawType, rawSize] = parts;
  if (rawType === undefined || rawSize === undefined) return null;
  if (!(ITEM_TYPES as readonly string[]).includes(rawType)) return null;
  if (!(SIZES as readonly string[]).includes(rawSize)) return null;
  return { itemType: rawType as ItemType, size: rawSize as Size };
}

export const ItemKeySchema = z
  .string()
  .refine((key) => parseItemKey(key) !== null, {
    message: "itemKey must be <itemType>#<size>",
  });

const IdSchema = z.string().min(1);
const EpochMsSchema = z.number().int().nonnegative();
const QtySchema = z.number().int().nonnegative();

export const LocationSchema = z.object({
  id: IdSchema,
  type: LocationTypeSchema,
  name: z.string().min(1),
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  address: z.string().min(1),
  coldNight: z.boolean().default(false),
  simulated: z.boolean().default(false),
});
export type Location = z.infer<typeof LocationSchema>;

export const BundleSchema = z.object({
  bundleId: IdSchema,
  pointId: IdSchema,
  itemType: ItemTypeSchema,
  size: SizeSchema,
  qty: QtySchema,
  status: BundleStatusSchema,
  heldBy: IdSchema.optional(),
  holdUntil: EpochMsSchema.optional(),
  offerId: IdSchema.optional(),
  allocationId: IdSchema.optional(),
  lastConfirmedAt: EpochMsSchema,
  createdAt: EpochMsSchema,
  simulated: z.boolean().default(false),
});
export type Bundle = z.infer<typeof BundleSchema>;

export const NeedSchema = z.object({
  shelterId: IdSchema,
  itemKey: ItemKeySchema,
  qtyNeeded: QtySchema,
  qtyAllocated: QtySchema,
  qtyDelivered: QtySchema,
  deadline: EpochMsSchema,
  updatedAt: EpochMsSchema,
  simulated: z.boolean().default(false),
});
export type Need = z.infer<typeof NeedSchema>;

export const ScoreFactorsSchema = z.object({
  urgency: z.number().nonnegative(),
  fit: z.number().nonnegative(),
  proximity: z.number().nonnegative(),
  fairness: z.number().nonnegative(),
});
export type ScoreFactors = z.infer<typeof ScoreFactorsSchema>;

export const OfferSchema = z.object({
  offerId: IdSchema,
  volunteerId: IdSchema,
  bundleId: IdSchema,
  shelterId: IdSchema,
  itemKey: ItemKeySchema,
  qty: z.number().int().positive(),
  score: z.number().nonnegative(),
  reason: z.string(),
  factors: ScoreFactorsSchema.optional(),
  status: OfferStatusSchema,
  expiresAt: EpochMsSchema,
  createdAt: EpochMsSchema,
  simulated: z.boolean().default(false),
});
export type Offer = z.infer<typeof OfferSchema>;

export const AllocationSchema = z.object({
  allocationId: IdSchema,
  bundleId: IdSchema,
  offerId: IdSchema.optional(),
  shelterId: IdSchema,
  itemKey: ItemKeySchema,
  qty: QtySchema,
  volunteerId: IdSchema,
  pickupPointId: IdSchema,
  status: AllocationStatusSchema,
  createdAt: EpochMsSchema,
  updatedAt: EpochMsSchema.optional(),
  simulated: z.boolean().default(false),
});
export type Allocation = z.infer<typeof AllocationSchema>;

export const DecisionOptionSchema = z.object({
  id: DecisionOptionIdSchema,
  kind: DecisionOptionKindSchema,
  qty: z.number().int().nonnegative().optional(),
  shelterId: IdSchema.optional(),
  shelterName: z.string().optional(),
  hubId: IdSchema.optional(),
  hubName: z.string().optional(),
  distanceKm: z.number().nonnegative().optional(),
  etaMinutes: z.number().nonnegative().optional(),
  reason: z.string().optional(),
  requiresInput: z.array(DecisionRequiredInputSchema).optional(),
});
export type DecisionOption = z.infer<typeof DecisionOptionSchema>;

export const DecisionSchema = z.object({
  decisionId: IdSchema,
  allocationId: IdSchema,
  volunteerId: IdSchema,
  shelterId: IdSchema,
  itemKey: ItemKeySchema,
  surplusQty: z.number().int().positive(),
  options: z.array(DecisionOptionSchema).length(3),
  recommendation: DecisionOptionIdSchema,
  status: DecisionStatusSchema,
  expiresAt: EpochMsSchema,
  createdAt: EpochMsSchema,
  chosenOption: DecisionOptionIdSchema.optional(),
  chosenShelterId: IdSchema.optional(),
  chosenQty: z.number().int().positive().optional(),
  decidedAt: EpochMsSchema.optional(),
});
export type Decision = z.infer<typeof DecisionSchema>;

export const StoredDecisionSchema = DecisionSchema.extend({
  taskToken: z.string().min(1),
});
export type StoredDecision = z.infer<typeof StoredDecisionSchema>;

export const KNOWN_EVENT_TYPES = [
  "BUNDLE_CREATED",
  "BUNDLE_CONFIRMED",
  "NEED_UPDATED",
  "OFFER_CREATED",
  "OFFER_ACCEPTED",
  "OFFER_DECLINED",
  "OFFER_EXPIRED",
  "OFFER_RANKED",
  "HOLD_EXPIRED",
  "HOLD_RELEASE_FAILED",
  "ALLOCATION_CREATED",
  "ALLOCATION_PICKED_UP",
  "ALLOCATION_DELIVERED",
  "ALLOCATION_REROUTED",
  "ALLOCATION_RETURNED",
  "AUTO_RELEASED",
  "REROUTE_DECISION_CREATED",
  "REROUTE_DECISION_DECIDED",
  "REROUTE_EXECUTED",
  "DECISION_TIMEOUT_DEFAULT",
  "MANUAL_REROUTE",
  "CONFLICT_PREVENTED",
  "COLD_NIGHT_ON",
  "COLD_NIGHT_OFF",
  "RECOUNT_REQUESTED",
  "PARSE_REQUEST",
] as const;
export type KnownEventType = (typeof KNOWN_EVENT_TYPES)[number];

export const EventSchema = z.object({
  id: IdSchema,
  entityId: IdSchema,
  ts: EpochMsSchema,
  type: z.string().min(1),
  actor: z.string().min(1),
  before: z.unknown().optional(),
  after: z.unknown().optional(),
  idempotencyKey: z.string().optional(),
  ledgerPk: z.literal("ALL").default("ALL"),
});
export type Event = z.infer<typeof EventSchema>;

export const ShelterStatSchema = z.object({
  shelterId: IdSchema,
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  occupancy: z.number().nonnegative(),
  deliveredByItemKey: z.record(
    ItemKeySchema,
    z.number().int().nonnegative(),
  ),
  simulated: z.boolean().default(false),
});
export type ShelterStat = z.infer<typeof ShelterStatSchema>;

export const ForecastFactorsSchema = z.object({
  base: z.number().nonnegative(),
  occupancyTrend: z.number().nonnegative(),
  coldMultiplier: z.number().nonnegative(),
});
export type ForecastFactors = z.infer<typeof ForecastFactorsSchema>;

export const PrePositionSuggestionSchema = z.object({
  qty: z.number().int().positive(),
  fromPointId: IdSchema,
  fromPointName: z.string().min(1),
  toShelterId: IdSchema,
  toShelterName: z.string().min(1),
  before: z.string().min(1),
  text: z.string().min(1),
});
export type PrePositionSuggestion = z.infer<typeof PrePositionSuggestionSchema>;

export const ForecastItemSchema = z.object({
  shelterId: IdSchema,
  itemKey: ItemKeySchema,
  predictedQty: QtySchema,
  factors: ForecastFactorsSchema,
  why: z.string(),
  confidence: ForecastConfidenceSchema,
  simulated: z.boolean(),
  prePosition: PrePositionSuggestionSchema.nullable().optional(),
});
export type ForecastItem = z.infer<typeof ForecastItemSchema>;

export const ParsedRequestItemSchema = z.object({
  itemType: ItemTypeSchema,
  size: SizeSchema,
  qty: z.number().int().min(1).max(500),
  deadlineHours: z.number().min(1).max(720),
});
export type ParsedRequestItem = z.infer<typeof ParsedRequestItemSchema>;

export const ParsedRequestParsedSchema = z.object({
  items: z.array(ParsedRequestItemSchema).min(1),
  confidence: z.number().min(0).max(1),
});
export type ParsedRequestParsed = z.infer<typeof ParsedRequestParsedSchema>;

export const ParsedRequestSchema = z.object({
  status: ParseStatusSchema,
  parsed: ParsedRequestParsedSchema,
  assumptions: z.array(z.string()),
  locale: LocaleSchema.optional(),
  parser: ParserKindSchema.optional(),
});
export type ParsedRequest = z.infer<typeof ParsedRequestSchema>;

export const ImpactStatsSchema = z.object({
  itemsDelivered: QtySchema,
  sheltersServed: QtySchema,
  conflictsPrevented: QtySchema,
  reroutesHandled: QtySchema,
  holdsExpired: QtySchema,
  summary: z.string(),
  summarySource: z.enum(["bedrock", "template"]),
});
export type ImpactStats = z.infer<typeof ImpactStatsSchema>;

export const ApiErrorSchema = z.object({
  error: z.string(),
  code: z.string(),
  fresh: z.unknown().optional(),
  suggestion: z.unknown().optional(),
});
export type ApiError = z.infer<typeof ApiErrorSchema>;

export const CreateBundleRequestSchema = z.object({
  pointId: IdSchema,
  itemType: ItemTypeSchema,
  size: SizeSchema,
  qty: z.number().int().positive(),
});
export type CreateBundleRequest = z.infer<typeof CreateBundleRequestSchema>;

export const ConfirmBundleRequestSchema = z.object({
  qty: QtySchema,
});
export type ConfirmBundleRequest = z.infer<typeof ConfirmBundleRequestSchema>;

export const ListBundlesQuerySchema = z.object({
  pointId: IdSchema.optional(),
  status: BundleStatusSchema.optional(),
});
export type ListBundlesQuery = z.infer<typeof ListBundlesQuerySchema>;

export const BundlesResponseSchema = z.object({
  bundles: z.array(BundleSchema),
});
export type BundlesResponse = z.infer<typeof BundlesResponseSchema>;

export const ListNeedsQuerySchema = z.object({
  shelterId: IdSchema.optional(),
});
export type ListNeedsQuery = z.infer<typeof ListNeedsQuerySchema>;

export const NeedsResponseSchema = z.object({
  needs: z.array(NeedSchema),
});
export type NeedsResponse = z.infer<typeof NeedsResponseSchema>;

export const UpdateNeedRequestSchema = z.object({
  qtyNeeded: QtySchema,
  deadline: EpochMsSchema.optional(),
});
export type UpdateNeedRequest = z.infer<typeof UpdateNeedRequestSchema>;

export const ParseRequestRequestSchema = z.object({
  text: z.string().min(1).max(4000),
  locale: LocaleSchema.optional(),
  audioBase64: z.string().optional(),
});
export type ParseRequestRequest = z.infer<typeof ParseRequestRequestSchema>;

export const GenerateOfferRequestSchema = z.object({
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
});
export type GenerateOfferRequest = z.infer<typeof GenerateOfferRequestSchema>;

export const MeOffersResponseSchema = z.object({
  offers: z.array(OfferSchema),
  allocations: z.array(AllocationSchema),
  pendingDecisions: z.array(DecisionSchema),
});
export type MeOffersResponse = z.infer<typeof MeOffersResponseSchema>;

export const RerouteDecisionRequestSchema = z.object({
  decisionId: IdSchema,
  option: DecisionOptionIdSchema,
  shelterId: IdSchema.optional(),
  qty: z.number().int().positive().optional(),
});
export type RerouteDecisionRequest = z.infer<
  typeof RerouteDecisionRequestSchema
>;

export const ForecastQuerySchema = z.object({
  shelterId: IdSchema.optional(),
});
export type ForecastQuery = z.infer<typeof ForecastQuerySchema>;

export const ForecastResponseSchema = z.array(ForecastItemSchema);
export type ForecastResponse = z.infer<typeof ForecastResponseSchema>;

export const LedgerQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).optional(),
  cursor: z.string().optional(),
});
export type LedgerQuery = z.infer<typeof LedgerQuerySchema>;

export const LedgerResponseSchema = z.object({
  events: z.array(EventSchema),
  nextCursor: z.string().nullable(),
});
export type LedgerResponse = z.infer<typeof LedgerResponseSchema>;

export const EmptyRequestSchema = z.object({});
export type EmptyRequest = z.infer<typeof EmptyRequestSchema>;

export const HTTP_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;
export type HttpMethod = (typeof HTTP_METHODS)[number];

export interface ApiRoute {
  readonly name: string;
  readonly method: HttpMethod;
  readonly path: string;
  readonly allowedRoles: readonly Role[];
  readonly request?: z.ZodTypeAny;
  readonly query?: z.ZodTypeAny;
  readonly response: z.ZodTypeAny;
  readonly errors: readonly number[];
  readonly idempotent: boolean;
  readonly notes?: string;
}

export const API_ROUTES = {
  createBundle: {
    name: "createBundle",
    method: "POST",
    path: "/bundles",
    allowedRoles: ["lead", "admin"],
    request: CreateBundleRequestSchema,
    response: BundleSchema,
    errors: [400, 401, 403, 409],
    idempotent: true,
  },
  confirmBundle: {
    name: "confirmBundle",
    method: "POST",
    path: "/bundles/{id}/confirm",
    allowedRoles: ["lead", "admin"],
    request: ConfirmBundleRequestSchema,
    response: BundleSchema,
    errors: [400, 401, 403, 404, 409],
    idempotent: true,
    notes: "{id} is the bundleId. Sets qty and lastConfirmedAt.",
  },
  listBundles: {
    name: "listBundles",
    method: "GET",
    path: "/bundles",
    allowedRoles: ["shelter", "volunteer", "lead", "admin"],
    query: ListBundlesQuerySchema,
    response: BundlesResponseSchema,
    errors: [400, 401, 403],
    idempotent: false,
  },
  listNeeds: {
    name: "listNeeds",
    method: "GET",
    path: "/needs",
    allowedRoles: ["shelter", "volunteer", "lead", "admin"],
    query: ListNeedsQuerySchema,
    response: NeedsResponseSchema,
    errors: [400, 401, 403],
    idempotent: false,
  },
  updateNeed: {
    name: "updateNeed",
    method: "PUT",
    path: "/needs/{shelterId}/{itemKey}",
    allowedRoles: ["shelter", "admin"],
    request: UpdateNeedRequestSchema,
    response: NeedSchema,
    errors: [400, 401, 403, 404, 409],
    idempotent: true,
    notes:
      "{itemKey} is URL-encoded itemType#size. A shelter may only update its own shelterId.",
  },
  parseRequest: {
    name: "parseRequest",
    method: "POST",
    path: "/requests/parse",
    allowedRoles: ["shelter", "admin"],
    request: ParseRequestRequestSchema,
    response: ParsedRequestSchema,
    errors: [400, 401, 403, 500],
    idempotent: true,
    notes:
      "Body requires text; locale and audioBase64 are optional. Never throws on bad model output; returns status needs_confirmation instead.",
  },
  generateOffer: {
    name: "generateOffer",
    method: "POST",
    path: "/offers/generate",
    allowedRoles: ["volunteer"],
    request: GenerateOfferRequestSchema,
    response: OfferSchema,
    errors: [400, 401, 403, 404, 409],
    idempotent: true,
    notes: "404 with code NO_MATCH when nothing is feasible.",
  },
  acceptOffer: {
    name: "acceptOffer",
    method: "POST",
    path: "/offers/{id}/accept",
    allowedRoles: ["volunteer"],
    request: EmptyRequestSchema,
    response: AllocationSchema,
    errors: [400, 401, 403, 404, 409],
    idempotent: true,
    notes: "{id} is the offerId. Caller must own the offer.",
  },
  declineOffer: {
    name: "declineOffer",
    method: "POST",
    path: "/offers/{id}/decline",
    allowedRoles: ["volunteer"],
    request: EmptyRequestSchema,
    response: OfferSchema,
    errors: [400, 401, 403, 404, 409],
    idempotent: true,
    notes: "{id} is the offerId. Caller must own the offer.",
  },
  pickupAllocation: {
    name: "pickupAllocation",
    method: "POST",
    path: "/allocations/{id}/pickup",
    allowedRoles: ["volunteer"],
    request: EmptyRequestSchema,
    response: AllocationSchema,
    errors: [400, 401, 403, 404, 409],
    idempotent: true,
    notes: "{id} is the allocationId. Caller must own the allocation.",
  },
  deliverAllocation: {
    name: "deliverAllocation",
    method: "POST",
    path: "/allocations/{id}/deliver",
    allowedRoles: ["volunteer"],
    request: EmptyRequestSchema,
    response: AllocationSchema,
    errors: [400, 401, 403, 404, 409],
    idempotent: true,
    notes: "{id} is the allocationId. Caller must own the allocation.",
  },
  getMeOffers: {
    name: "getMeOffers",
    method: "GET",
    path: "/me/offers",
    allowedRoles: ["volunteer"],
    response: MeOffersResponseSchema,
    errors: [401, 403],
    idempotent: false,
    notes: "pendingDecisions never include taskToken.",
  },
  submitDecision: {
    name: "submitDecision",
    method: "POST",
    path: "/reroute/{allocationId}/decision",
    allowedRoles: ["volunteer"],
    request: RerouteDecisionRequestSchema,
    response: DecisionSchema,
    errors: [400, 401, 403, 404, 409],
    idempotent: true,
    notes:
      "Caller must own the allocation. Option C requires shelterId and qty (qty <= surplusQty).",
  },
  getForecast: {
    name: "getForecast",
    method: "GET",
    path: "/forecast",
    allowedRoles: ["shelter", "volunteer", "lead", "admin"],
    query: ForecastQuerySchema,
    response: ForecastResponseSchema,
    errors: [400, 401, 403],
    idempotent: false,
  },
  getLedger: {
    name: "getLedger",
    method: "GET",
    path: "/ledger",
    allowedRoles: ["admin"],
    query: LedgerQuerySchema,
    response: LedgerResponseSchema,
    errors: [400, 401, 403],
    idempotent: false,
  },
  getImpactStats: {
    name: "getImpactStats",
    method: "GET",
    path: "/stats/impact",
    allowedRoles: ["admin"],
    response: ImpactStatsSchema,
    errors: [401, 403],
    idempotent: false,
  },
} as const satisfies Record<string, ApiRoute>;

export type RouteName = keyof typeof API_ROUTES;
export type ApiRouteTable = typeof API_ROUTES;
export type ApiRouteSpec = (typeof API_ROUTES)[RouteName];
