// The tests: the server's in src/, and the page's logic in web/src/. Its own file, so
// Vite's root (web/) doesn't apply to them.
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: { include: ["src/**/*.test.ts", "web/src/**/*.test.ts"] },
});
