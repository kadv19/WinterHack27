import type { ApiError } from "@shared/contract";

export class ConflictError extends Error {
  readonly status = 409;
  readonly code: string;
  readonly fresh: unknown;
  readonly suggestion: unknown;

  constructor(err: ApiError) {
    super(err.error || "Conflict");
    this.name = "ConflictError";
    this.code = err.code;
    this.fresh = err.fresh;
    this.suggestion = err.suggestion;
  }
}

export class ApiHttpError extends Error {
  readonly status: number;
  readonly code: string;
  readonly body: unknown;

  constructor(status: number, code: string, message: string, body: unknown) {
    super(message);
    this.name = "ApiHttpError";
    this.status = status;
    this.code = code;
    this.body = body;
  }
}

export type MockOptions = {
  /** When true, mock mode will return a 409 ConflictError for this call (demo). */
  simulateConflict?: boolean;
  /** Demo-only: force the current pending offer's expiresAt into the past. */
  expireOffers?: boolean;
  /** Demo-only: fail the request as a network error without changing mock state. */
  simulateNetworkError?: boolean;
  /** Optional latency override in ms. */
  latencyMs?: number;
};
