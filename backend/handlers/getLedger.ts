import { API_ROUTES, LedgerQuerySchema } from "../../shared/contract";
import { getLedger } from "../domain/queries";
import { getUser, ok, parseQuery, withHttp } from "../lib/http";
import { requireRole } from "../lib/roles";

const route = API_ROUTES.getLedger;

export const handler = withHttp(async (event) => {
  const user = getUser(event);
  requireRole(user, route.allowedRoles);
  const query = parseQuery(event, LedgerQuerySchema);
  const page = await getLedger({
    ...(query.limit !== undefined ? { limit: query.limit } : {}),
    ...(query.cursor !== undefined ? { cursor: query.cursor } : {}),
  });
  return ok(page);
});
