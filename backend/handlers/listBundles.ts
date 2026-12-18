import {
  API_ROUTES,
  ListBundlesQuerySchema,
} from "../../shared/contract";
import { listBundles } from "../domain/queries";
import { getUser, ok, parseQuery, withHttp } from "../lib/http";
import { requireRole } from "../lib/roles";

const route = API_ROUTES.listBundles;

export const handler = withHttp(async (event) => {
  const user = getUser(event);
  requireRole(user, route.allowedRoles);
  const query = parseQuery(event, ListBundlesQuerySchema);
  const bundles = await listBundles({
    ...(query.pointId !== undefined ? { pointId: query.pointId } : {}),
    ...(query.status !== undefined ? { status: query.status } : {}),
  });
  return ok({ bundles });
});
