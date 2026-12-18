import {
  API_ROUTES,
  UpdateNeedRequestSchema,
} from "../../shared/contract";
import { updateNeed } from "../domain/stock";
import {
  forbidden,
  getPathParam,
  getUser,
  okMutation,
  parseBody,
  requireIdempotencyKey,
  withHttp,
} from "../lib/http";
import { hasRole, requireRole } from "../lib/roles";

const route = API_ROUTES.updateNeed;

export const handler = withHttp(async (event) => {
  const user = getUser(event);
  requireRole(user, route.allowedRoles);
  const shelterId = getPathParam(event, "shelterId");
  const itemKey = getPathParam(event, "itemKey");
  if (!hasRole(user, "admin") && user.userId !== shelterId) {
    return forbidden(
      "Shelters can only update their own needs",
      "FORBIDDEN",
    );
  }
  const body = parseBody(event, UpdateNeedRequestSchema);
  const idempotencyKey = requireIdempotencyKey(event);
  const result = await updateNeed({
    shelterId,
    itemKey,
    qtyNeeded: body.qtyNeeded,
    ...(body.deadline !== undefined ? { deadline: body.deadline } : {}),
    actor: user.userId,
    idempotencyKey,
  });
  return okMutation(result);
});
