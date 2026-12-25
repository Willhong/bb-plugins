// Loads real plugins (their own server.ts, their own SDK) into the SDK's fake
// host and exposes what an agent sees of them: tools and instructions.
// Nothing about a plugin is copied here, so an eval measures the checkout it
// is pointed at.
import { existsSync, realpathSync } from "node:fs";
import { mkdir, readFile, stat } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";

export type ToolReply = { text: string; isError: boolean };
export type LoadedPlugin = {
  id: string;
  tools: { name: string; description: string; inputSchema: unknown; instructions: string | null }[];
  instructions: string | null;
  call(name: string, input: unknown): Promise<ToolReply>;
};

export type PluginEnv = { workspace: string; storage: string; registry: string | null };

const THREAD = "thr_evalthread";

async function readHostFile({ path: target }: { path: string }) {
  try {
    const info = await stat(target);
    const bytes = await readFile(target);
    const text = bytes.toString("utf8");
    const binary = Buffer.compare(Buffer.from(text, "utf8"), bytes) !== 0;
    return {
      path: target,
      name: path.basename(target),
      sizeBytes: info.size,
      content: binary ? bytes.toString("base64") : text,
      contentEncoding: binary ? ("base64" as const) : ("utf8" as const),
    };
  } catch (cause) {
    throw Object.assign(new Error(`file not found: ${target}`), { status: 404, cause });
  }
}

function flatten(result: unknown): ToolReply {
  if (typeof result === "string") return { text: result, isError: false };
  const value = result as { isError?: boolean; content?: { type: string; text?: string }[] };
  return {
    text: (value.content ?? []).map((part) => part.text ?? "").join("\n"),
    isError: value.isError === true,
  };
}

export async function loadPlugin(id: string, dir: string, env: PluginEnv): Promise<LoadedPlugin> {
  const root = realpathSync(dir);
  const require = createRequire(path.join(root, "package.json"));
  // Older SDK bundles call `require` for Node's own modules, which BB provides.
  (globalThis as { require?: NodeJS.Require }).require ??= require;
  const fromPlugin = (name: string) => import(pathToFileURL(resolveImport(require, root, name)).href);
  const { createFakePluginHost } = await fromPlugin("@get-bb/plugin-sdk/testing");
  const { z } = await fromPlugin("zod");

  const options: Record<string, unknown> = {
    pluginId: id,
    dataDir: path.join(env.storage, ".bb-data"),
    sdk: {
      threads: {
        get: async () => ({
          id: THREAD,
          parentThreadId: null,
          environment: { path: env.workspace, hostId: "host_eval" },
        }),
        storageLocation: async () => ({ storageRootPath: env.storage, hostId: "host_eval" }),
        list: async () => [],
      },
      files: { read: readHostFile },
    },
  };
  await mkdir(path.join(env.storage, ".bb-data"), { recursive: true });

  if (existsSync(path.join(root, "host.ts")) && id === "hsr") {
    const { experimental_createHostEntryHarness } = await fromPlugin("@get-bb/plugin-sdk/testing/host");
    const entry = (await import(pathToFileURL(path.join(root, "host.ts")).href)).default;
    const worker = experimental_createHostEntryHarness(entry);
    options.settings = { registryHostId: "host_eval", registryPath: env.registry ?? "", nodeBinary: process.execPath };
    options.experimental_callHostRpc = ({ method, input }: { method: string; input: unknown }) =>
      worker.experimental_call(method, input as never);
  }

  const host = createFakePluginHost(options);
  await (await import(pathToFileURL(path.join(root, "server.ts")).href)).default(host.bb);
  const resolved = await host.harness.resolveAgentConfiguration({
    pluginMetadata: {},
    thread: { id: THREAD, title: null, parentThreadId: null, sourceThreadId: null },
    project: { id: "proj_eval", kind: "standard", name: "eval", gitRemoteUrl: null },
    environment: { id: "env_eval", name: null, path: env.workspace, branchName: null, workspaceProvisionType: null },
    host: { id: "host_eval", name: "eval" },
    provider: { id: "claude-code", model: "eval", capabilities: { supportsNativeUserQuestion: false } },
    origin: { kind: null, pluginId: null },
  });

  return {
    id,
    instructions: resolved.instructions ?? null,
    tools: resolved.tools.map((tool: any) => ({
      name: tool.name,
      description: tool.description,
      instructions: tool.instructions ?? null,
      inputSchema: toJsonSchema(z, tool),
    })),
    async call(name, input) {
      try {
        return flatten(await host.harness.callAgentTool(name, input, { threadId: THREAD }));
      } catch (error) {
        // The wording BB gives the agent when a tool throws.
        return { text: `Tool "${name}" failed: ${error instanceof Error ? error.message : String(error)}`, isError: true };
      }
    },
  };
}

function resolveImport(require: NodeJS.Require, root: string, name: string): string {
  try {
    return require.resolve(name);
  } catch {
    // ESM-only export: read the package's exports map ourselves.
    const [scope, pkg, ...rest] = name.split("/");
    const base = name.startsWith("@") ? `${scope}/${pkg}` : scope;
    const sub = name.startsWith("@") ? rest : [pkg, ...rest].filter(Boolean);
    const dir = path.join(root, "node_modules", base);
    const manifest = require(path.join(dir, "package.json"));
    const target = manifest.exports[sub.length === 0 ? "." : `./${sub.join("/")}`];
    return path.join(dir, typeof target === "string" ? target : (target.import ?? target.default));
  }
}

function toJsonSchema(z: any, tool: any): unknown {
  const schema = tool.inputSchema ?? tool.parametersJsonSchema ?? tool.parameters;
  if (schema && typeof schema === "object" && "type" in schema && !("_zod" in schema) && !("_def" in schema)) return schema;
  return z.toJSONSchema(schema, { io: "input" });
}

/** The plugin part of the system prompt, in the words and order BB uses. */
export function systemPrompt(plugins: LoadedPlugin[]): string {
  const parts: string[] = [];
  for (const plugin of plugins)
    for (const tool of plugin.tools)
      if (tool.instructions)
        parts.push(`The following instructions come from the BB plugin "${plugin.id}" for its tool "${tool.name}":\n\n${tool.instructions}`);
  for (const plugin of plugins)
    if (plugin.instructions)
      parts.push(`The following dynamic instructions come from the BB plugin "${plugin.id}":\n\n${plugin.instructions}`);
  return parts.join("\n\n");
}
