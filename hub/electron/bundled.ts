/// <reference types="vite/client" />
import { discover, type Manifest } from "@alrai/assistant/plugins";

// Vite enumerates our source tree at build time. No path comes from IPC or a data folder.
// Keep this import separate from Node's JSON-with-attributes imports in the engines.
const files = import.meta.glob<string>("../../plugins/*/plugin.json", { eager: true, query: "?raw", import: "default" });
const manifests = Object.fromEntries(Object.entries(files).map(([file, json]) => [file, JSON.parse(json) as Manifest]));
const engines = import.meta.glob<Record<string, unknown>>("../../plugins/*/index.ts");

export const bundled = (home: string) => discover(home, manifests, engines);
