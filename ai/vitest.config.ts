import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["parse-request/**/*.test.ts"],
    testTimeout: 15000,
  },
});
