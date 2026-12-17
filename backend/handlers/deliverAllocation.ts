import { API_ROUTES } from "../../shared/contract";
import { getUser, notImplemented, withHttp } from "../lib/http";
import { requireRole } from "../lib/roles";

const route = API_ROUTES.deliverAllocation;

export const handler = withHttp(async (event) => {
  const user = getUser(event);
  requireRole(user, route.allowedRoles);
  return notImplemented();
});
