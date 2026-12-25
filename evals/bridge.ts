// Modes:
//   bridge.ts mcp    <config.json>  MCP stdio server named like BB's bridge
//   bridge.ts prompt <config.json>  print the plugins' system prompt text
//   bridge.ts replay <config.json>  run recorded tool inputs, print JSON
import { appendFileSync, readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { loadPlugin, systemPrompt, type LoadedPlugin } from "./plugins.ts";

const [mode, configPath] = process.argv.slice(2);
const config = JSON.parse(readFileSync(configPath, "utf8")) as {
  plugins: Record<string, string>;
  env: { workspace: string; storage: string; registry: string | null };
  log?: string;
  replays?: { id: string; tool: string; input: unknown }[];
};

// Plugins may print while loading; stdout belongs to the protocol.
console.log = console.info = (...args: unknown[]) => console.error(...args);

const plugins: LoadedPlugin[] = [];
for (const [id, dir] of Object.entries(config.plugins)) plugins.push(await loadPlugin(id, dir, config.env));
const owner = (tool: string) => plugins.find((plugin) => plugin.tools.some(({ name }) => name === tool));

if (mode === "prompt") {
  process.stdout.write(systemPrompt(plugins), () => process.exit(0));
} else if (mode === "replay") {
  const results = [];
  for (const { id, tool, input } of config.replays ?? []) {
    const plugin = owner(tool);
    results.push({ id, tool, ...(plugin ? await plugin.call(tool, input) : { text: `no tool ${tool}`, isError: true }) });
  }
  process.stdout.write(JSON.stringify(results), () => process.exit(0));
} else {
  const send = (message: unknown) => process.stdout.write(`${JSON.stringify(message)}\n`);
  for await (const line of createInterface({ input: process.stdin })) {
    if (line.trim() === "") continue;
    const { id, method, params } = JSON.parse(line);
    if (id === undefined) continue;
    if (method === "initialize") {
      send({
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: params.protocolVersion,
          capabilities: { tools: {} },
          serverInfo: { name: "bb-bridge", version: "0.0.0" },
        },
      });
    } else if (method === "tools/list") {
      const tools = plugins.flatMap((plugin) =>
        plugin.tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })),
      );
      send({ jsonrpc: "2.0", id, result: { tools } });
    } else if (method === "tools/call") {
      const plugin = owner(params.name);
      const reply = plugin
        ? await plugin.call(params.name, params.arguments ?? {})
        : { text: `Unknown tool ${params.name}`, isError: true };
      if (config.log) appendFileSync(config.log, `${JSON.stringify({ tool: params.name, input: params.arguments, ...reply })}\n`);
      send({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: reply.text }], isError: reply.isError } });
    } else {
      send({ jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${method}` } });
    }
  }
  process.exit(0);
}
