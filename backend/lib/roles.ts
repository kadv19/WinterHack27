import type { Role } from "../../shared/contract";
import { HttpError, type ApiUser } from "./http";

export function hasRole(user: ApiUser, allowed: Role | readonly Role[]): boolean {
  const required = typeof allowed === "string" ? [allowed] : allowed;
  return required.some((role) => user.groups.includes(role));
}

export function requireRole(user: ApiUser, allowed: Role | readonly Role[]): void {
  if (!hasRole(user, allowed)) {
    throw new HttpError(403, "You do not have permission to perform this action", {
      code: "FORBIDDEN",
    });
  }
}
