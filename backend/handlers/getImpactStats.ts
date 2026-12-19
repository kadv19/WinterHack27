import { API_ROUTES } from "../../shared/contract";
import { getImpactStats } from "../domain/impact";
import { getUser, ok, withHttp } from "../lib/http";
import { requireRole } from "../lib/roles";

const route = API_ROUTES.getImpactStats;

export const handler = withHttp(async (event) => {
  const user = getUser(event);
  requireRole(user, route.allowedRoles);
  const stats = await getImpactStats();
  return ok(stats);
});
