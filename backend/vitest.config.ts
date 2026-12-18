import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["domain/**/*.test.ts"],
    globalSetup: ["./test/globalSetup.ts"],
    testTimeout: 30000,
    hookTimeout: 180000,
    fileParallelism: false,
    pool: "forks",
  },
});
