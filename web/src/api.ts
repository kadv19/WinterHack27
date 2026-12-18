import { z } from "zod";
import {
  API_ROUTES,
  ApiErrorSchema,
  IDEMPOTENCY_HEADER,
  type ApiRoute,
  type RouteName,
} from "@shared/contract";
import { ConflictError, ApiHttpError, type MockOptions } from "./api/types";
import { mockRequest } from "./mock/mockApi";
import { isMockMode } from "./auth/amplify";

export { ConflictError, ApiHttpError, type MockOptions };

type RouteDef<N extends RouteName> = (typeof API_ROUTES)[N];
export type RouteRequest<N extends RouteName> = RouteDef<N> extends { request: z.ZodTypeAny }
  ? z.infer<RouteDef<N>["request"]>
  : never;
export type RouteQuery<N extends RouteName> = RouteDef<N> extends { query: z.ZodTypeAny }
  ? z.infer<RouteDef<N>["query"]>
  : never;
export type RouteResponse<N extends RouteName> = z.infer<RouteDef<N>["response"]>;

function getApiBase(): string {
  const v = import.meta.env.VITE_API_URL;
  return typeof v === "string" && v.trim() ? v.trim().replace(/\/$/, "") : "";
}

function randomIdempotencyKey(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) return crypto.randomUUID();
  return `idem_${Date.now()}_${Math.random().toString(16).slice(2)}`;
}

function fillPath(path: string, params?: Record<string, string | number>): string {
  if (!params) return path;
  return path.replace(/\{(\w+)\}/g, (_, key: string) => {
    const val = params[key];
    if (val === undefined) throw new Error(`Missing path param: ${key}`);
    return encodeURIComponent(String(val));
  });
}

function toQuery(query: unknown): string {
  if (!query || typeof query !== "object") return "";
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(query as Record<string, unknown>)) {
    if (v === undefined || v === null || v === "") continue;
    params.set(k, String(v));
  }
  const s = params.toString();
  return s ? `?${s}` : "";
}

async function parseJsonSafe(res: Response): Promise<unknown> {
  const text = await res.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

let tokenProvider: (() => Promise<string | null> | string | null) | null = null;
export function setAuthTokenProvider(fn: (() => Promise<string | null> | string | null) | null) {
  tokenProvider = fn;
}

async function resolveToken(): Promise<string | null> {
  if (tokenProvider) return await tokenProvider();
  if (isMockMode()) return "mock-id-token";
  // Fallback: read from Amplify session (Amplify manages storage).
  try {
    const { fetchAuthSession } = await import("aws-amplify/auth");
    const session = await fetchAuthSession();
    return session.tokens?.idToken?.toString() ?? null;
  } catch {
    return null;
  }
}

export interface CallOptions<N extends RouteName> {
  pathParams?: Record<string, string | number>;
  query?: RouteQuery<N>;
  body?: RouteRequest<N>;
  mock?: MockOptions;
  signal?: AbortSignal;
  /** Override the generated Idempotency-Key (e.g. to reuse on retry). */
  idempotencyKey?: string;
}

export async function callRoute<N extends RouteName>(
  name: N,
  options: CallOptions<N> = {},
): Promise<RouteResponse<N>> {
  const route = API_ROUTES[name] as ApiRoute;
  const { pathParams, query, body, mock, signal, idempotencyKey } = options;

  if (route.query) route.query.parse(query ?? {});
  if (route.request) route.request.parse(body ?? (route.method === "GET" ? undefined : {}));

  const isMutating = route.method !== "GET";

  if (isMockMode()) {
    const key = idempotencyKey ?? (isMutating ? randomIdempotencyKey() : undefined);
    const result = await mockRequest(name, { pathParams, query, body, mock, idempotencyKey: key });
    return route.response.parse(result) as RouteResponse<N>;
  }

  const url = `${getApiBase()}${fillPath(route.path, pathParams)}${toQuery(query)}`;
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  const token = await resolveToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  if (isMutating) headers[IDEMPOTENCY_HEADER] = idempotencyKey ?? randomIdempotencyKey();

  const res = await fetch(url, {
    method: route.method,
    headers,
    body: isMutating ? JSON.stringify(body ?? {}) : undefined,
    signal,
  });

  const payload = await parseJsonSafe(res);

  if (res.status === 409) {
    const parsed = ApiErrorSchema.safeParse(payload);
    if (parsed.success) throw new ConflictError(parsed.data);
    throw new ConflictError({ error: "Conflict", code: "CONFLICT", fresh: payload, suggestion: undefined });
  }

  if (!res.ok) {
    const parsed = ApiErrorSchema.safeParse(payload);
    if (parsed.success) {
      throw new ApiHttpError(res.status, parsed.data.code, parsed.data.error, parsed.data);
    }
    throw new ApiHttpError(res.status, "HTTP_ERROR", `Request failed (${res.status})`, payload);
  }

  return route.response.parse(payload) as RouteResponse<N>;
}

// Convenience typed helpers (used by pages). All go through callRoute for mock/409/idempotency handling.
export const api = {
  listBundles: (query?: RouteQuery<"listBundles">, mock?: MockOptions) =>
    callRoute("listBundles", { query, mock }),
  createBundle: (body: RouteRequest<"createBundle">, mock?: MockOptions) =>
    callRoute("createBundle", { body, mock }),
  confirmBundle: (id: string, body: RouteRequest<"confirmBundle">, mock?: MockOptions) =>
    callRoute("confirmBundle", { pathParams: { id }, body, mock }),
  listNeeds: (query?: RouteQuery<"listNeeds">, mock?: MockOptions) =>
    callRoute("listNeeds", { query, mock }),
  updateNeed: (
    shelterId: string,
    itemKey: string,
    body: RouteRequest<"updateNeed">,
    mock?: MockOptions,
  ) => callRoute("updateNeed", { pathParams: { shelterId, itemKey }, body, mock }),
  parseRequest: (body: RouteRequest<"parseRequest">, mock?: MockOptions) =>
    callRoute("parseRequest", { body, mock }),
  generateOffer: (body: RouteRequest<"generateOffer">, mock?: MockOptions) =>
    callRoute("generateOffer", { body, mock }),
  acceptOffer: (id: string, mock?: MockOptions) =>
    callRoute("acceptOffer", { pathParams: { id }, body: {}, mock }),
  declineOffer: (id: string, mock?: MockOptions) =>
    callRoute("declineOffer", { pathParams: { id }, body: {}, mock }),
  pickupAllocation: (id: string, mock?: MockOptions) =>
    callRoute("pickupAllocation", { pathParams: { id }, body: {}, mock }),
  deliverAllocation: (id: string, mock?: MockOptions) =>
    callRoute("deliverAllocation", { pathParams: { id }, body: {}, mock }),
  getMeOffers: (mock?: MockOptions) => callRoute("getMeOffers", { mock }),
  submitDecision: (
    allocationId: string,
    body: RouteRequest<"submitDecision">,
    mock?: MockOptions,
    idempotencyKey?: string,
  ) =>
    callRoute("submitDecision", {
      pathParams: { allocationId },
      body,
      mock,
      idempotencyKey,
    }),
  getForecast: (query?: RouteQuery<"getForecast">, mock?: MockOptions) =>
    callRoute("getForecast", { query, mock }),
  getLedger: (query?: RouteQuery<"getLedger">, mock?: MockOptions) =>
    callRoute("getLedger", { query, mock }),
  getImpactStats: (mock?: MockOptions) => callRoute("getImpactStats", { mock }),
};
