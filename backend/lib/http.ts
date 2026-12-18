import type {
  APIGatewayProxyEventV2WithJWTAuthorizer,
  APIGatewayProxyStructuredResultV2,
} from "aws-lambda";
import type { ZodError, ZodType, ZodTypeDef } from "zod";
import {
  DomainConflictError,
  DomainForbiddenError,
  DomainNotFoundError,
  DomainValidationError,
} from "../domain/errors";
import {
  IDEMPOTENCY_HEADER,
  IDEMPOTENT_REPLAY_HEADER,
  ROLES,
  type ApiError,
  type Role,
} from "../../shared/contract";

export type ApiEvent = APIGatewayProxyEventV2WithJWTAuthorizer;
export type ApiResult = APIGatewayProxyStructuredResultV2;
export type RouteHandler = (event: ApiEvent) => Promise<ApiResult>;

export interface ApiUser {
  readonly userId: string;
  readonly groups: Role[];
}

export interface HttpErrorOptions {
  readonly code?: string;
  readonly fresh?: unknown;
  readonly suggestion?: unknown;
}

const JSON_HEADERS: Record<string, string> = {
  "content-type": "application/json",
};

function defaultErrorCode(statusCode: number): string {
  switch (statusCode) {
    case 400:
      return "BAD_REQUEST";
    case 401:
      return "UNAUTHORIZED";
    case 403:
      return "FORBIDDEN";
    case 404:
      return "NOT_FOUND";
    case 409:
      return "CONFLICT";
    case 501:
      return "NOT_IMPLEMENTED";
    default:
      return statusCode >= 500 ? "INTERNAL_ERROR" : "ERROR";
  }
}

function errorBody(
  error: string,
  code: string,
  fresh?: unknown,
  suggestion?: unknown,
): ApiError {
  return {
    error,
    code,
    ...(fresh !== undefined ? { fresh } : {}),
    ...(suggestion !== undefined ? { suggestion } : {}),
  };
}

export class HttpError extends Error {
  readonly statusCode: number;
  readonly code: string;
  readonly fresh?: unknown;
  readonly suggestion?: unknown;

  constructor(statusCode: number, message: string, options: HttpErrorOptions = {}) {
    super(message);
    this.name = "HttpError";
    this.statusCode = statusCode;
    this.code = options.code ?? defaultErrorCode(statusCode);
    this.fresh = options.fresh;
    this.suggestion = options.suggestion;
  }
}

export function json(
  statusCode: number,
  body: unknown,
  headers: Record<string, string> = {},
): ApiResult {
  return {
    statusCode,
    headers: { ...JSON_HEADERS, ...headers },
    body: JSON.stringify(body),
  };
}

export function ok<T>(
  body: T,
  statusCode = 200,
  headers: Record<string, string> = {},
): ApiResult {
  return json(statusCode, body, headers);
}

export function okMutation<T>(mutation: {
  readonly result: T;
  readonly replayed: boolean;
}): ApiResult {
  return ok(
    mutation.result,
    200,
    mutation.replayed ? { [IDEMPOTENT_REPLAY_HEADER]: "true" } : {},
  );
}

export function badRequest(error: string, code = "BAD_REQUEST"): ApiResult {
  return json(400, errorBody(error, code));
}

export function unauthorized(error = "Unauthorized", code = "UNAUTHORIZED"): ApiResult {
  return json(401, errorBody(error, code));
}

export function forbidden(error = "Forbidden", code = "FORBIDDEN"): ApiResult {
  return json(403, errorBody(error, code));
}

export function notFound(error = "Not found", code = "NOT_FOUND"): ApiResult {
  return json(404, errorBody(error, code));
}

export function conflict409(
  error: string,
  code: string,
  fresh?: unknown,
  suggestion?: unknown,
): ApiResult {
  return json(409, errorBody(error, code, fresh, suggestion));
}

export function notImplemented(): ApiResult {
  return json(501, { error: "not implemented" });
}

export function getHeader(event: ApiEvent, name: string): string | undefined {
  const headers = event.headers;
  if (!headers) {
    return undefined;
  }
  const wanted = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === wanted && value !== undefined && value !== "") {
      return value;
    }
  }
  return undefined;
}

export function getIdempotencyKey(event: ApiEvent): string | undefined {
  const raw = getHeader(event, IDEMPOTENCY_HEADER);
  const trimmed = raw?.trim();
  return trimmed !== undefined && trimmed.length > 0 ? trimmed : undefined;
}

export function requireIdempotencyKey(event: ApiEvent): string {
  const key = getIdempotencyKey(event);
  if (!key) {
    throw new HttpError(400, `Missing required ${IDEMPOTENCY_HEADER} header`, {
      code: "MISSING_IDEMPOTENCY_KEY",
    });
  }
  return key;
}

function readJsonBody(event: ApiEvent): unknown {
  const raw = event.body;
  if (raw === undefined || raw === null || raw === "") {
    return {};
  }
  const text = event.isBase64Encoded
    ? Buffer.from(raw, "base64").toString("utf8")
    : raw;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new HttpError(400, "Request body must be valid JSON", {
      code: "INVALID_JSON",
    });
  }
}

function validationError(error: ZodError): HttpError {
  const issue = error.issues[0];
  const location = issue && issue.path.length > 0 ? `${issue.path.join(".")}: ` : "";
  return new HttpError(400, `${location}${issue?.message ?? "Invalid request"}`, {
    code: "VALIDATION_ERROR",
  });
}

export function parseBody<T>(
  event: ApiEvent,
  schema: ZodType<T, ZodTypeDef, unknown>,
): T {
  const parsed = schema.safeParse(readJsonBody(event));
  if (!parsed.success) {
    throw validationError(parsed.error);
  }
  return parsed.data;
}

export function parseQuery<T>(
  event: ApiEvent,
  schema: ZodType<T, ZodTypeDef, unknown>,
): T {
  const parsed = schema.safeParse(event.queryStringParameters ?? {});
  if (!parsed.success) {
    throw validationError(parsed.error);
  }
  return parsed.data;
}

export function getPathParam(event: ApiEvent, name: string): string {
  const raw = event.pathParameters?.[name];
  if (raw === undefined || raw === "") {
    throw new HttpError(400, `Missing path parameter ${name}`, {
      code: "MISSING_PATH_PARAMETER",
    });
  }
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

function parseGroups(raw: unknown): Role[] {
  const candidates: string[] = [];
  if (Array.isArray(raw)) {
    for (const value of raw) {
      if (typeof value === "string") {
        candidates.push(value);
      }
    }
  } else if (typeof raw === "string") {
    const trimmed = raw.trim();
    const unwrapped =
      trimmed.startsWith("[") && trimmed.endsWith("]")
        ? trimmed.slice(1, -1)
        : trimmed;
    for (const value of unwrapped.split(/[\s,]+/)) {
      if (value.length > 0) {
        candidates.push(value);
      }
    }
  }

  const groups: Role[] = [];
  for (const candidate of candidates) {
    const normalized = candidate.trim();
    if (
      (ROLES as readonly string[]).includes(normalized) &&
      !groups.includes(normalized as Role)
    ) {
      groups.push(normalized as Role);
    }
  }
  return groups;
}

export function getUser(event: ApiEvent): ApiUser {
  const claims = event.requestContext?.authorizer?.jwt?.claims;
  const sub = claims?.["sub"];
  if (typeof sub !== "string" || sub.trim() === "") {
    throw new HttpError(401, "Authenticated user is missing a subject claim", {
      code: "UNAUTHORIZED",
    });
  }
  return {
    userId: sub,
    groups: parseGroups(claims?.["cognito:groups"]),
  };
}

export function withHttp(handler: RouteHandler): RouteHandler {
  return async (event) => {
    try {
      return await handler(event);
    } catch (error) {
      if (error instanceof HttpError) {
        return json(
          error.statusCode,
          errorBody(error.message, error.code, error.fresh, error.suggestion),
        );
      }
      if (error instanceof DomainConflictError) {
        return conflict409(
          error.message,
          error.code,
          error.fresh,
          error.suggestion,
        );
      }
      if (error instanceof DomainNotFoundError) {
        return notFound(error.message, error.code);
      }
      if (error instanceof DomainForbiddenError) {
        return forbidden(error.message, error.code);
      }
      if (error instanceof DomainValidationError) {
        return badRequest(error.message, error.code);
      }
      console.error("Unhandled API error", error);
      return json(500, errorBody("Internal server error", "INTERNAL_ERROR"));
    }
  };
}
