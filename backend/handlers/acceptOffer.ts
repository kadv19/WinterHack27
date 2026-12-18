import { API_ROUTES } from "../../shared/contract";
import { acceptOffer } from "../domain/offers";
import {
  getPathParam,
  getUser,
  okMutation,
  requireIdempotencyKey,
  withHttp,
} from "../lib/http";
import { requireRole } from "../lib/roles";

const route = API_ROUTES.acceptOffer;

export const handler = withHttp(async (event) => {
  const user = getUser(event);
  requireRole(user, route.allowedRoles);
  const offerId = getPathParam(event, "id");
  const idempotencyKey = requireIdempotencyKey(event);
  const result = await acceptOffer({
    offerId,
    volunteerId: user.userId,
    idempotencyKey,
  });
  return okMutation(result);
});
