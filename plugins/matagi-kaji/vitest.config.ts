import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: [
      "scripts/**/__tests__/**/*.test.ts",
      "skills/**/scripts/__tests__/**/*.test.ts",
    ],
  },
});
