import { realpathSync, statSync } from "node:fs";
import { isAbsolute, relative, sep } from "node:path";
import { pathIn } from "@alrai/kit";

export function webLink(value: string) {
  if (typeof value === "string" && /^https?:\/\//i.test(value) && URL.canParse(value)) {
    const url = new URL(value);
    if (!url.username && !url.password) return url.href;
  }
  throw new Error("Open a web link that starts with http:// or https://.");
}

export function pluginPath(home: string, plugin: string, file: string) {
  try {
    const root = realpathSync(pathIn(home, plugin));
    const path = file === "." ? root : realpathSync(pathIn(root, file));
    const part = relative(root, path);
    if (!isAbsolute(part) && part !== ".." && !part.startsWith(".." + sep)) {
      const stat = statSync(path);
      if (stat.isDirectory() || stat.isFile()) return { path, directory: stat.isDirectory() };
    }
  } catch { /* Missing files and links must not expose local paths. */ }
  throw new Error("Choose an existing file or folder inside this plugin’s folder.");
}
