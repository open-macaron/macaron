import swc from "unplugin-swc";
import { defineConfig } from "vitest/config";

export default defineConfig({
  // SWC emits decorator metadata, which Nest's dependency injection reads at runtime.
  plugins: [swc.vite({ jsc: { target: "es2023" }, module: { type: "es6" } })],
  // Workspace packages resolve to their TypeScript sources in tests, no build needed.
  resolve: { conditions: ["@open-macaron/source"] },
  ssr: { resolve: { conditions: ["@open-macaron/source"] } },
  test: {
    projects: [
      { extends: true, test: { name: "scripts", include: ["scripts/test/**/*.test.ts"] } },
      { extends: true, test: { name: "contracts", include: ["packages/contracts/test/**/*.test.ts"] } },
      { extends: true, test: { name: "agent-cli", include: ["packages/agent-cli/test/**/*.test.ts"] } },
      { extends: true, test: { name: "knowledge-cli", include: ["packages/knowledge-cli/test/**/*.test.ts"] } },
      { extends: true, test: { name: "owners", include: ["packages/owners/test/**/*.test.ts"] } },
      { extends: true, test: { name: "providers", include: ["packages/providers/test/**/*.test.ts"] } },
      { extends: true, test: { name: "config-cli", include: ["packages/config-cli/test/**/*.test.ts"] } },
      { extends: true, test: { name: "review", include: ["packages/review/test/**/*.test.ts"] } },
      { extends: true, test: { name: "controller", include: ["packages/controller/test/unit/**/*.test.ts"] } },
      // The web app's own Vite config (SvelteKit's plugin), not the root's SWC.
      { extends: "./packages/web/vite.config.ts", test: { name: "web", root: "packages/web", include: ["test/**/*.test.ts"] } },
      {
        extends: true,
        test: { name: "controller-live", include: ["packages/controller/test/live/**/*.test.ts"] },
      },
      {
        extends: true,
        test: {
          name: "controller-integration",
          include: ["packages/controller/test/integration/**/*.test.ts"],
          testTimeout: 120_000,
          hookTimeout: 180_000,
        },
      },
    ],
    coverage: {
      provider: "v8",
      include: ["packages/*/src/**"],
      exclude: ["**/generated/**"],
    },
  },
});
