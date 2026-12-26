import { defineConfig } from "vite";

// Compile the TypeScript workspaces for Electron. Keep the sandbox preload standalone.
export default defineConfig({
  ssr: { noExternal: [/^@alrai\//] },
  build: {
    ssr: true,
    outDir: "out",
    rollupOptions: {
      input: { main: "electron/main.ts", preload: "electron/preload.cts" },
      external: ["electron", "@openai/codex-sdk"],
      output: { entryFileNames: chunk => chunk.name === "preload" ? "preload.cjs" : "[name].js" },
    },
  },
});
