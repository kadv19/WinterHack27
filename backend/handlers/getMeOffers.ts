import { API_ROUTES } from "../../shared/contract";
import {
  listVolunteerAllocations,
  listVolunteerOffers,
  listVolunteerPendingDecisions,
} from "../domain/queries";
import { getUser, ok, withHttp } from "../lib/http";
import { requireRole } from "../lib/roles";

const route = API_ROUTES.getMeOffers;

export const handler = withHttp(async (event) => {
  const user = getUser(event);
  requireRole(user, route.allowedRoles);
  const [offers, allocations, pendingDecisions] = await Promise.all([
    listVolunteerOffers(user.userId),
    listVolunteerAllocations(user.userId),
    listVolunteerPendingDecisions(user.userId),
  ]);
  return ok({ offers, allocations, pendingDecisions });
});
