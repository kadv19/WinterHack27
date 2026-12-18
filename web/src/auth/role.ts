import { ROLES, type Role } from "@shared/contract";

export function parseRole(groups: unknown): Role | null {
  if (!Array.isArray(groups)) return null;
  for (const g of groups) {
    if (typeof g === "string" && (ROLES as readonly string[]).includes(g)) {
      return g as Role;
    }
  }
  return null;
}

export function roleHome(role: Role): string {
  switch (role) {
    case "shelter":
      return "/shelter";
    case "volunteer":
      return "/volunteer";
    case "lead":
      return "/lead";
    case "admin":
      return "/admin";
  }
}

export function roleLabel(role: Role): string {
  switch (role) {
    case "shelter":
      return "Shelter";
    case "volunteer":
      return "Volunteer";
    case "lead":
      return "Lead";
    case "admin":
      return "Admin";
  }
}
