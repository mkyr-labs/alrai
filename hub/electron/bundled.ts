/// <reference types="vite/client" />
import { discover, type Manifest } from "./plugins.ts";

// Vite enumerates our source tree at build time. No path comes from IPC or a data folder.
const manifests = import.meta.glob<Manifest>("../../plugins/*/plugin.json", { eager: true, import: "default" });
const engines = import.meta.glob<Record<string, unknown>>("../../plugins/*/index.ts");

export const bundled = (home: string) => discover(home, manifests, engines);
