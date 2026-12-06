// Runs only the oracle files. The unit tests stay on `bun test`.
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: { include: ["src/**/*.oracle.ts"] },
});
