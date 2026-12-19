import { defineConfig } from "vitest/config";
export default defineConfig({ define: { __BUILD_COMMIT__: JSON.stringify("test"), __BUILD_TIME__: JSON.stringify("") }, test: { include: ["tests/**/*.test.ts"], environment: "node" } });
