import { API_ROUTES } from "../../shared/contract";
import { deliverAllocation } from "../domain/offers";
import {
  getPathParam,
  getUser,
  okMutation,
  requireIdempotencyKey,
  withHttp,
} from "../lib/http";
import { requireRole } from "../lib/roles";

const route = API_ROUTES.deliverAllocation;

export const handler = withHttp(async (event) => {
  const user = getUser(event);
  requireRole(user, route.allowedRoles);
  const allocationId = getPathParam(event, "id");
  const idempotencyKey = requireIdempotencyKey(event);
  const result = await deliverAllocation({
    allocationId,
    volunteerId: user.userId,
    idempotencyKey,
  });
  return okMutation(result);
});
