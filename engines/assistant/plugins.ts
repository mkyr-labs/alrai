import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import type { jsonSchemaValidator } from "@modelcontextprotocol/sdk/validation";
import { pathIn, withPluginReader } from "@alrai/kit";

// Use the SDK interface. Its optional custom Ajv constructor type is incompatible with NodeNext.
const { AjvJsonSchemaValidator } = createRequire(import.meta.url)("@modelcontextprotocol/sdk/validation/ajv") as
  { AjvJsonSchemaValidator: new () => jsonSchemaValidator };

type Command = {
  description: string;
  tool: boolean;
  requiresApproval: boolean;
  readOnly?: boolean;
  arguments: Record<string, object>;
  required: string[];
};
export type Manifest = {
  id: string;
  name: string;
  version: string;
  reads: string[];
  screen?: string;
  icon?: string;
  calendar?: boolean;
  review?: string;
  schedule?: { command: string; every: "1m" };
  commands: Record<string, Command>;
};
type Args = Record<string, unknown>;
type Entry = (home: string, input: Args & { command: string }) => unknown;
type Plugin = {
  manifest: Manifest;
  load: () => Promise<Record<string, unknown>>;
  entry?: Entry;
};
export type Request = { id: string; summary: string; session?: string; turn?: string; stale?: string };
export type Run = (command: string, args?: Args) => Promise<unknown>;
const decisions = new Set(["propose", "pending", "approve", "cancel"]);

export function discover(home: string, manifests: Record<string, Manifest>,
  engines: Record<string, () => Promise<Record<string, unknown>>>) {
  const validator = new AjvJsonSchemaValidator();
  const checks = new Map<Command, ReturnType<typeof validator.getValidator>>();
  const plugins = new Map<string, Plugin>();

  for (const [file, manifest] of Object.entries(manifests)) {
    const { id, name } = manifest;
    const load = engines[file.replace(/plugin\.json$/, "index.ts")];
    if (!load || !/^[a-z][a-z0-9-]*$/.test(id) || file.split("/").at(-2) !== id ||
        (manifest.screen && manifest.screen !== "@alrai/" + id + "/screen")) {
      throw new Error("Check the plugin entry for " + name + ".");
    }
    plugins.set(id, { manifest, load });
  }

  function validate({ name, commands }: Manifest, command: string, args: object) {
    if (typeof command !== "string" || !Object.hasOwn(commands, command)) throw new Error("Unknown " + name + " command.");
    const spec = commands[command]!;
    let check = checks.get(spec);
    if (!check) {
      check = validator.getValidator({
        type: "object", properties: spec.arguments, required: spec.required, additionalProperties: false,
      });
      checks.set(spec, check);
    }
    if (!args || Object.getPrototypeOf(args) !== Object.prototype || Object.hasOwn(args, "command") || !check(args).valid) {
      throw new Error("Check the fields for " + name + " · " + command + ".");
    }
  }

  function target(caller: Manifest, name: string) {
    if (!caller.reads.includes(name)) throw new Error("This plugin cannot read " + name + ".");
    const [id = "", command = ""] = name.split(".");
    const plugin = plugins.get(id);
    const spec = plugin?.manifest.commands[command];
    if (plugin && spec?.readOnly === true && spec.requiresApproval === false) return { plugin, command };
  }

  // readPlugin is synchronous. Import each permitted target once before
  // entering the caller, including when a read itself needs another read.
  async function prepare(plugin: Plugin, seen = new Set<Plugin>()) {
    if (seen.has(plugin)) return;
    seen.add(plugin);
    const { manifest } = plugin;
    if (!plugin.entry) {
      const module = await plugin.load();
      const fn = module[manifest.id] ?? module.default;
      if (typeof fn !== "function") throw new Error("Couldn’t open " + manifest.name + ".");
      plugin.entry = fn as Entry;
    }
    for (const name of manifest.reads) {
      const read = target(manifest, name);
      if (read) await prepare(read.plugin, seen);
    }
  }

  function invoke(plugin: Plugin, command: string, args: object): unknown {
    return withPluginReader((name, fields) => {
      const read = target(plugin.manifest, name);
      if (!read) return;
      validate(read.plugin.manifest, read.command, fields);
      return invoke(read.plugin, read.command, fields);
    }, () => plugin.entry!(home, { ...args, command }));
  }

  const installed = Object.values(manifests);
  function bind(id: string): Run {
    const plugin = plugins.get(id);
    if (!plugin) throw new Error("Plugin not installed.");
    return async (command, args = {}) => {
      validate(plugin.manifest, command, args);
      await prepare(plugin);
      return invoke(plugin, command, args);
    };
  }
  const catalog = installed.flatMap(({ id, commands }) =>
    Object.entries(commands).filter(([command, spec]) => spec.tool === true && !decisions.has(command))
      .map(([command, { description, arguments: fields, required, requiresApproval }]) => ({
        plugin: id, command, description, arguments: fields, required, requiresApproval,
      })));
  const list = installed.map(({ id, name, version, icon, screen, calendar, review }) => ({
    id, name, version, icon, screen, calendar, review, chat: catalog.some(tool => tool.plugin === id),
  }));
  const schedules = installed.flatMap(({ id, commands, schedule }) => {
    if (schedule?.every !== "1m") return [];
    const { command } = schedule;
    if (typeof command !== "string" || !/^[a-z][a-zA-Z0-9-]*$/.test(command) || decisions.has(command) ||
        !Object.hasOwn(commands, command) || commands[command]!.requiresApproval !== false) return [];
    return [{ id, command }];
  });

  async function tool(plugin: string, command: string, args: Args, session: string, turn: string) {
    if (command === "purge") throw new Error("I can’t delete items for good in chat. Only you can do that in Trash.");
    const spec = catalog.find(c => c.plugin === plugin && c.command === command);
    if (!spec) throw new Error("That command isn’t available in chat.");
    const run = bind(plugin);
    if (spec.requiresApproval === false) return { result: await run(command, args) };
    const manifest = plugins.get(plugin)!.manifest;
    validate(manifest, command, args);
    const { commands } = manifest;
    if (![...decisions].every(key => Object.hasOwn(commands, key) && !commands[key]!.tool)) {
      throw new Error("This plugin can’t request approval.");
    }
    // Validate the original command before wrapping it. The model never chooses
    // the queue operation, session, turn or decision.
    const request = await run("propose", {
      change: { ...args, command },
      ...(commands.propose!.arguments.session && { session }),
      ...(commands.propose!.arguments.turn && { turn }),
    }) as Request;
    return { pending: request.id };
  }

  async function pending(only?: string) {
    const queues = await Promise.all(installed.map(async ({ id, name, commands }) => {
      if (only && id !== only) return [];
      if (!commands.pending || commands.pending.tool || commands.pending.requiresApproval) return [];
      try {
        // An unused plugin has no requests. Its engine can stay unloaded.
        if (!existsSync(pathIn(home, id))) return [];
        const items = await bind(id)("pending") as Request[];
        return items.map(item => ({ plugin: id, name, item }));
      } catch {
        console.warn("Could not check approvals for " + name + ". Will retry.");
        return [];
      }
    }));
    return queues.flat();
  }
  async function search(query: string) {
    const groups = await Promise.all(installed.map(async ({ id, name, commands, screen, calendar }) => {
      const spec = commands.search;
      if (!screen || calendar || spec?.readOnly !== true || spec.requiresApproval !== false) return [];
      try {
        const rows = await bind(id)("search", { query });
        if (!Array.isArray(rows)) return [];
        return rows.slice(0, 12).flatMap(row => {
          if (typeof row?.id !== "string" || !row.id || typeof row.title !== "string" || typeof row.detail !== "string") return [];
          return [{ address: "plugin:" + id + ":" + row.id, plugin: id, target: row.id as string,
            title: row.title as string, text: row.detail.slice(0, 120) as string }];
        });
      } catch {
        console.warn("Could not search " + name + ".");
        return [];
      }
    }));
    return groups.flat();
  }
  return { list, bind, pending, search, schedules, tools: { catalog, call: tool, pending } };
}
