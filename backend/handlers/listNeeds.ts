import { API_ROUTES, ListNeedsQuerySchema } from "../../shared/contract";
import { listNeeds } from "../domain/queries";
import { getUser, ok, parseQuery, withHttp } from "../lib/http";
import { requireRole } from "../lib/roles";

const route = API_ROUTES.listNeeds;

export const handler = withHttp(async (event) => {
  const user = getUser(event);
  requireRole(user, route.allowedRoles);
  const query = parseQuery(event, ListNeedsQuerySchema);
  const needs = await listNeeds({
    ...(query.shelterId !== undefined
      ? { shelterId: query.shelterId }
      : {}),
  });
  return ok({ needs });
});
