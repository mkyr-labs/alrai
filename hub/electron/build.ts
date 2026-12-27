import { defineConfig } from "vite";

// Bundle workspace TypeScript for the main process. A sandboxed preload requires CommonJS.
export default defineConfig(({ mode }) => {
  const preload = mode === "preload";
  return {
    ssr: { noExternal: [/^@alrai\//] },
    build: {
      ssr: preload ? "electron/preload.ts" : true,
      outDir: "out",
      emptyOutDir: !preload,
      rollupOptions: {
        input: preload ? undefined : { main: "electron/main.ts", oauth: "../engines/ai/oauth.ts" },
        external: ["electron", "@openai/codex-sdk"],
        output: preload ? { format: "cjs", entryFileNames: "preload.cjs" } : {},
      },
    },
  };
});
