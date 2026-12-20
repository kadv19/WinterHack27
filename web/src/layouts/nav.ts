import type { Role } from "@shared/contract";

export interface NavItem {
  to: string;
  label: string;
  icon: "home" | "map" | "list" | "stats";
}

export function navForRole(role: Role): NavItem[] {
  switch (role) {
    case "shelter":
      return [
        { to: "/shelter", label: "Home", icon: "home" },
        { to: "/shelter", label: "Needs", icon: "list" },
      ];
    case "volunteer":
      return [
        { to: "/volunteer", label: "Home", icon: "home" },
        { to: "/volunteer", label: "Route", icon: "map" },
      ];
    case "lead":
      return [
        { to: "/lead", label: "Home", icon: "home" },
        { to: "/lead", label: "Bundles", icon: "list" },
      ];
    case "admin":
      return [
        { to: "/admin", label: "Home", icon: "home" },
        { to: "/admin/impact", label: "Impact", icon: "stats" },
        { to: "/admin/ledger", label: "Ledger", icon: "list" },
      ];
  }
}
