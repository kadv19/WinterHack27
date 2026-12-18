export class DomainConflictError extends Error {
  readonly code: string;
  readonly fresh?: unknown;
  readonly suggestion?: unknown;

  constructor(
    message: string,
    code: string,
    fresh?: unknown,
    suggestion?: unknown,
  ) {
    super(message);
    this.name = "DomainConflictError";
    this.code = code;
    this.fresh = fresh;
    this.suggestion = suggestion;
  }
}

export class DomainNotFoundError extends Error {
  readonly code: string;

  constructor(message: string, code = "NOT_FOUND") {
    super(message);
    this.name = "DomainNotFoundError";
    this.code = code;
  }
}

export class DomainForbiddenError extends Error {
  readonly code: string;

  constructor(message: string, code = "FORBIDDEN") {
    super(message);
    this.name = "DomainForbiddenError";
    this.code = code;
  }
}

export class DomainValidationError extends Error {
  readonly code: string;

  constructor(message: string, code = "VALIDATION_ERROR") {
    super(message);
    this.name = "DomainValidationError";
    this.code = code;
  }
}
