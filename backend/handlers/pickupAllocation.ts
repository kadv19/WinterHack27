import { API_ROUTES } from "../../shared/contract";
import { pickupAllocation } from "../domain/offers";
import {
  getPathParam,
  getUser,
  okMutation,
  requireIdempotencyKey,
  withHttp,
} from "../lib/http";
import { requireRole } from "../lib/roles";

const route = API_ROUTES.pickupAllocation;

export const handler = withHttp(async (event) => {
  const user = getUser(event);
  requireRole(user, route.allowedRoles);
  const allocationId = getPathParam(event, "id");
  const idempotencyKey = requireIdempotencyKey(event);
  const result = await pickupAllocation({
    allocationId,
    volunteerId: user.userId,
    idempotencyKey,
  });
  return okMutation(result);
});
