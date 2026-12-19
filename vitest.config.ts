import { defineConfig } from "vitest/config";
export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    exclude: ["**/node_modules/**"],
    env: { KEY_DIR: ".artifacts/unit-keys" },
  },
});
