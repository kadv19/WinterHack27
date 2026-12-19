import {
  API_ROUTES,
  RerouteDecisionRequestSchema,
} from "../../shared/contract";
import { submitRerouteDecision } from "../domain/reroute";
import {
  getPathParam,
  getUser,
  okMutation,
  parseBody,
  requireIdempotencyKey,
  withHttp,
} from "../lib/http";
import { requireRole } from "../lib/roles";

const route = API_ROUTES.submitDecision;

export const handler = withHttp(async (event) => {
  const user = getUser(event);
  requireRole(user, route.allowedRoles);
  const allocationId = getPathParam(event, "allocationId");
  const body = parseBody(event, RerouteDecisionRequestSchema);
  const idempotencyKey = requireIdempotencyKey(event);
  const result = await submitRerouteDecision({
    allocationId,
    decisionId: body.decisionId,
    option: body.option,
    ...(body.shelterId !== undefined ? { shelterId: body.shelterId } : {}),
    ...(body.qty !== undefined ? { qty: body.qty } : {}),
    volunteerId: user.userId,
    idempotencyKey,
  });
  return okMutation(result);
});
