import { API_ROUTES, ForecastQuerySchema } from "../../shared/contract";
import { getForecasts } from "../domain/forecast";
import { getUser, ok, parseQuery, withHttp } from "../lib/http";
import { requireRole } from "../lib/roles";

const route = API_ROUTES.getForecast;

export const handler = withHttp(async (event) => {
  const user = getUser(event);
  requireRole(user, route.allowedRoles);
  const query = parseQuery(event, ForecastQuerySchema);
  const forecasts = await getForecasts(
    query.shelterId !== undefined ? { shelterId: query.shelterId } : {},
  );
  return ok(forecasts);
});
