import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["*.test.ts"],
    env: {
      SEED_CENTER_LAT: "12.9716",
      SEED_CENTER_LNG: "77.5946",
    },
  },
});
