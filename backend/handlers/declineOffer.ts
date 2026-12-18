import { API_ROUTES } from "../../shared/contract";
import { declineOffer } from "../domain/offers";
import {
  getPathParam,
  getUser,
  okMutation,
  requireIdempotencyKey,
  withHttp,
} from "../lib/http";
import { requireRole } from "../lib/roles";

const route = API_ROUTES.declineOffer;

export const handler = withHttp(async (event) => {
  const user = getUser(event);
  requireRole(user, route.allowedRoles);
  const offerId = getPathParam(event, "id");
  const idempotencyKey = requireIdempotencyKey(event);
  const result = await declineOffer({
    offerId,
    volunteerId: user.userId,
    idempotencyKey,
  });
  return okMutation(result);
});
