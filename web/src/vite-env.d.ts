/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_USE_MOCK?: string;
  readonly VITE_API_URL?: string;
  readonly VITE_MAP_STYLE_URL?: string;
  readonly VITE_USER_POOL_ID?: string;
  readonly VITE_USER_POOL_CLIENT_ID?: string;
  readonly VITE_USER_POOL_REGION?: string;
  readonly VITE_SEED_CENTER_LAT?: string;
  readonly VITE_SEED_CENTER_LNG?: string;
  readonly VITE_SHELTER_ID?: string;
  /** Optional POST endpoint that synthesizes speech via Amazon Polly. */
  readonly VITE_POLLY_URL?: string;
  /** Presentation mode: larger type, hide debug controls, show presenter panel. */
  readonly VITE_DEMO?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
