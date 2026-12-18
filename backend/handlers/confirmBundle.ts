import {
  API_ROUTES,
  ConfirmBundleRequestSchema,
} from "../../shared/contract";
import { confirmBundleCount } from "../domain/offers";
import {
  getPathParam,
  getUser,
  okMutation,
  parseBody,
  requireIdempotencyKey,
  withHttp,
} from "../lib/http";
import { requireRole } from "../lib/roles";

const route = API_ROUTES.confirmBundle;

export const handler = withHttp(async (event) => {
  const user = getUser(event);
  requireRole(user, route.allowedRoles);
  const bundleId = getPathParam(event, "id");
  const body = parseBody(event, ConfirmBundleRequestSchema);
  const idempotencyKey = requireIdempotencyKey(event);
  const result = await confirmBundleCount({
    bundleId,
    qty: body.qty,
    actor: user.userId,
    idempotencyKey,
  });
  return okMutation(result);
});
