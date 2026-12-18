import {
  API_ROUTES,
  CreateBundleRequestSchema,
} from "../../shared/contract";
import { createBundle } from "../domain/stock";
import {
  getUser,
  okMutation,
  parseBody,
  requireIdempotencyKey,
  withHttp,
} from "../lib/http";
import { requireRole } from "../lib/roles";

const route = API_ROUTES.createBundle;

export const handler = withHttp(async (event) => {
  const user = getUser(event);
  requireRole(user, route.allowedRoles);
  const body = parseBody(event, CreateBundleRequestSchema);
  const idempotencyKey = requireIdempotencyKey(event);
  const result = await createBundle({
    pointId: body.pointId,
    itemType: body.itemType,
    size: body.size,
    qty: body.qty,
    actor: user.userId,
    idempotencyKey,
  });
  return okMutation(result);
});
