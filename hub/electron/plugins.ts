import { existsSync } from "node:fs";
import { AjvJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/ajv";
import { pathIn } from "@alrai/kit";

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
  screen?: string;
  icon?: string;
  calendar?: boolean;
  review?: string;
  commands: Record<string, Command>;
};
type Args = Record<string, unknown>;
export type Entry = (home: string, input: Args & { command: string }) => unknown;
export type Request = { id: string; summary: string; session?: string; turn?: string };
export type Run = (command: string, args?: Args) => Promise<unknown>;
const decisions = new Set(["propose", "pending", "approve", "cancel"]);

export function discover(home: string, manifests: Record<string, Manifest>,
  engines: Record<string, () => Promise<Record<string, unknown>>>) {
  const validator = new AjvJsonSchemaValidator();
  const checks = new Map<Command, ReturnType<typeof validator.getValidator>>();
  const plugins = new Map<string, { run: Run; validate: (command: string, args: Args) => void }>();

  for (const [file, manifest] of Object.entries(manifests)) {
    const { id, name, commands } = manifest;
    const load = engines[file.replace(/plugin\.json$/, "index.ts")];
    if (!load || !/^[a-z][a-z0-9-]*$/.test(id) || file.split("/").at(-2) !== id ||
        (manifest.screen && manifest.screen !== "@alrai/" + id + "/screen")) {
      throw new Error("Check the plugin entry for " + name + ".");
    }
    let entry: Entry | undefined;
    function validate(command: string, args: Args) {
      if (typeof command !== "string" || !Object.hasOwn(commands, command)) throw new Error("Unknown " + name + " command.");
      const spec = commands[command];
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
    const run: Run = async (command, args = {}) => {
      validate(command, args);
      const input = { ...args, command };
      if (!entry) {
        const module = await load();
        const fn = module[id] ?? module.default;
        if (typeof fn !== "function") throw new Error("Couldn’t open " + name + ".");
        entry = fn as Entry;
      }
      return entry(home, input);
    };
    plugins.set(id, { validate, run });
  }

  const installed = Object.values(manifests);
  const list = installed.map(({ id, name, version, icon, screen, calendar, review }) => ({
    id, name, version, icon, screen, calendar, review,
  }));
  function bind(id: string): Run {
    const plugin = plugins.get(id);
    if (!plugin) throw new Error("Plugin not installed.");
    return plugin.run;
  }
  const catalog = installed.flatMap(({ id, commands }) =>
    Object.entries(commands).filter(([command, spec]) => spec.tool === true && !decisions.has(command))
      .map(([command, spec]) => ({ ...spec, plugin: id, command })));

  async function tool(plugin: string, command: string, args: Args, session: string, turn: string) {
    const spec = catalog.find(c => c.plugin === plugin && c.command === command);
    if (!spec) throw new Error("That command isn’t available in chat.");
    const run = bind(plugin);
    if (spec.requiresApproval === false) return { result: await run(command, args) };
    plugins.get(plugin)!.validate(command, args);
    const commands = installed.find(m => m.id === plugin)!.commands;
    if (![...decisions].every(key => Object.hasOwn(commands, key) && !commands[key].tool)) {
      throw new Error("This plugin can’t request approval.");
    }
    // Validate the original command before wrapping it. The model never chooses
    // the queue operation, session, turn or decision.
    const request = await run("propose", {
      change: { ...args, command },
      ...(commands.propose.arguments.session && { session }),
      ...(commands.propose.arguments.turn && { turn }),
    }) as Request;
    return { pending: request.id };
  }

  async function pending() {
    const queues = await Promise.all(installed.map(async ({ id, name, commands }) => {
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
  return { list, bind, pending, tools: { catalog, call: tool } };
}
