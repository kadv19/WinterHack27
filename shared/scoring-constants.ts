export const URGENCY_SCALE = 5;
export const COLD_NIGHT_BOOST = 1.5;
export const PROXIMITY_POINT_TO_SHELTER_KM = 5;
export const PROXIMITY_VOLUNTEER_TO_POINT_KM = 10;
export const FAIRNESS_WEIGHT = 0.5;

export const HOLD_SECONDS = 120;
export const DECISION_TIMEOUT_SECONDS = 90;

export const HOLD_MS = HOLD_SECONDS * 1000;
export const DECISION_TIMEOUT_MS = DECISION_TIMEOUT_SECONDS * 1000;

export const OFFER_GENERATE_MAX_ATTEMPTS = 5;

export const REROUTE_MAX_DISTANCE_KM = 10;

export const COLD_NIGHT_TEMP_C = 12;
export const COLD_NIGHT_LOOKAHEAD_HOURS = 12;

export const FORECAST_COLD_BASE_TEMP_C = 14;
export const FORECAST_COLD_PER_DEGREE = 0.08;
export const FORECAST_COLD_MIN = 1.0;
export const FORECAST_COLD_MAX = 1.6;

export const FORECAST_OCCUPANCY_TREND_MIN = 0.7;
export const FORECAST_OCCUPANCY_TREND_MAX = 1.5;

export const FORECAST_BASE_DAYS = 14;
export const FORECAST_TREND_DAYS = 3;

export const FRESHNESS_GREEN_MAX_MS = 30 * 60 * 1000;
export const FRESHNESS_AMBER_MAX_MS = 2 * 60 * 60 * 1000;
export const RECOUNT_AFTER_MS = 2 * 60 * 60 * 1000;

export const WEATHER_CACHE_MINUTES = 30;
