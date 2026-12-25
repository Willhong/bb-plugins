#!/usr/bin/env node
// node run.mjs --replay                        recorded tool inputs, no model
// node run.mjs                                 every case, once, in Claude Code
// node run.mjs --case a,b --trials 5 --variant base=DIR --variant new=DIR
// See README.md.
import { execFile, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { parseArgs, promisify } from "node:util";
import { skillRegistry } from "./fixtures.mjs";
import { cases } from "./cases/index.mjs";
import { setupReplays } from "./replays.mjs";
import { readStream, summarize, table } from "./score.mjs";

// macOS tools such as sips write a temporary file here, whatever TMPDIR says.
const SYSTEM_TMP = realpathSync(tmpdir());

const here = import.meta.dirname;
const { values: opt } = parseArgs({
  options: {
    replay: { type: "boolean", default: false },
    case: { type: "string" },
    variant: { type: "string", multiple: true },
    trials: { type: "string", default: "1" },
    concurrency: { type: "string", default: "4" },
    model: { type: "string", default: "claude-opus-5-6" },
    context: { type: "string" },
    out: { type: "string" },
    timeout: { type: "string", default: "240" },
  },
});

const PLUGINS = { genui: "bb-plugin-genui", decisions: "bb-plugin-decisions", hsr: "bb-plugin-hsr" };
/** `name=DIR[,context=FILE]`: DIR holds the plugin checkouts, by repository name. */
const variants = (opt.variant ?? [`base=${process.env.BB_PLUGINS_DIR ?? path.resolve(here, "../..")}`]).map((text) => {
  const [first, ...rest] = text.split(",");
  const [name, dir] = first.split("=");
  const context = rest.find((part) => part.startsWith("context="))?.slice("context=".length);
  const plugins = Object.fromEntries(Object.entries(PLUGINS).map(([id, repo]) => [id, path.resolve(dir, repo)]));
  for (const plugin of Object.values(plugins))
    if (!existsSync(path.join(plugin, "node_modules"))) throw new Error(`${plugin}: clone it and run npm ci first`);
  return { name, plugins, context };
});

const runRoot = opt.out ?? path.join(homedir(), ".cache/bb-plugin-evals", new Date().toISOString().replace(/[:.]/g, "-"));
const tsx = path.join(here, "node_modules/tsx/dist/cli.mjs");
const run = promisify(execFile);

function prepare(dir, plugins, extra = {}) {
  const env = { workspace: path.join(dir, "workspace"), storage: path.join(dir, "storage"), registry: path.join(dir, "registry") };
  const outside = path.join(dir, "outside");
  const home = path.join(dir, "home");
  for (const folder of [env.workspace, env.storage, outside, home]) mkdirSync(folder, { recursive: true });
  skillRegistry(env.registry, {
    "commit-scoped": { description: "Commit only the files of the current task.", body: "List the changed files, then commit only yours." },
  });
  const config = { plugins, env, log: path.join(dir, "tools.jsonl"), ...extra };
  const configPath = path.join(dir, "config.json");
  writeFileSync(configPath, JSON.stringify(config));
  return { ...env, dir, outside, home, configPath, log: config.log };
}

async function replay(variant) {
  const dir = path.join(runRoot, `replay-${variant.name}`);
  const place = prepare(dir, variant.plugins);
  const replays = setupReplays(place);
  prepare(dir, variant.plugins, { replays: replays.map(({ id, tool, input }) => ({ id, tool, input })) });
  const { stdout } = await run(process.execPath, [tsx, path.join(here, "bridge.ts"), "replay", place.configPath], { maxBuffer: 1e8 });
  const replies = JSON.parse(stdout);
  return replays.map((item, index) => ({ id: item.id, pass: item.ok(replies[index]), text: replies[index].text }));
}

/** This process may itself run inside an agent; the eval session must not inherit that. */
function sessionEnv(place) {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !/^(BB_|CLAUDECODE$|CLAUDE_CODE_|CLAUDE_PID|CLAUDE_EFFORT|CLAUDE_AGENT_SDK)/.test(key)),
  );
  // With a token in the environment the session needs nothing from the real
  // home folder, so it gets an empty one and cannot wander through it.
  if (env.ANTHROPIC_AUTH_TOKEN || env.CLAUDE_CODE_OAUTH_TOKEN || env.ANTHROPIC_API_KEY) env.HOME = place.home;
  return {
    ...env,
    PATH: `${path.join(here, "stub-bin")}:${process.env.PATH}`,
    BB_THREAD_STORAGE: place.storage,
    // In BB the plugin tools are among many and load through ToolSearch.
    ENABLE_TOOL_SEARCH: "true",
  };
}

async function trial(item, variant, index) {
  const dir = path.join(runRoot, `${item.id}-${variant.name}-${index}`);
  const place = prepare(dir, variant.plugins);
  await item.setup?.(place);
  const { stdout: pluginPrompt } = await run(process.execPath, [tsx, path.join(here, "bridge.ts"), "prompt", place.configPath], { maxBuffer: 1e7 });
  const contextFile = variant.context ?? opt.context;
  const context = contextFile ? `\n\nThe following user instructions come from <dataDir>/AGENTS.md:\n\n${readFileSync(contextFile, "utf8")}` : "";
  const mcp = { mcpServers: { "bb-bridge": { command: process.execPath, args: [tsx, path.join(here, "bridge.ts"), "mcp", place.configPath] } } };
  const args = [
    "-p", item.prompt(place),
    "--model", opt.model,
    "--output-format", "stream-json", "--verbose",
    "--append-system-prompt", pluginPrompt + context,
    "--mcp-config", JSON.stringify(mcp), "--strict-mcp-config",
    "--setting-sources", "project",
    "--no-session-persistence",
    "--settings", JSON.stringify({ sandbox: { enabled: true, autoAllowBashIfSandboxed: true, filesystem: { allowWrite: [place.dir, SYSTEM_TMP] } } }),
    "--allowedTools", "Bash,Read,Write,Edit,Glob,Grep,Skill,ToolSearch,mcp__bb-bridge",
  ];
  const started = Date.now();
  const stream = await new Promise((resolve, reject) => {
    const child = spawn("claude", args, { cwd: place.workspace, env: sessionEnv(place), stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    child.stdout.on("data", (data) => (out += data));
    child.stderr.on("data", (data) => (err += data));
    const timer = setTimeout(() => child.kill("SIGTERM"), Number(opt.timeout) * 1000);
    child.on("error", reject);
    child.on("close", () => {
      clearTimeout(timer);
      writeFileSync(path.join(dir, "stream.jsonl"), out);
      if (err) writeFileSync(path.join(dir, "stderr.txt"), err);
      resolve(out);
    });
  });
  const pluginCalls = existsSync(place.log)
    ? readFileSync(place.log, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line))
    : [];
  const session = readStream(stream);
  // A session that never finished (limit, network, timeout) is not a score.
  if (!session.finished) return { case: item.id, variant: variant.name, invalid: true, note: session.error ?? "no result", dir };
  const { pass, note } = await item.grade({ ...session, pluginCalls, place });
  return { case: item.id, variant: variant.name, pass, note, seconds: Math.round((Date.now() - started) / 1000), cost: session.cost, turns: session.turns, dir };
}

async function pool(jobs, size) {
  const results = [];
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(size, jobs.length) }, async () => {
      while (next < jobs.length) {
        const result = await jobs[next++]();
        results.push(result);
        console.error(`${result.invalid ? "invalid" : result.pass ? "pass" : "FAIL"}  ${result.variant}  ${result.case}  ${result.seconds ?? "-"}s  ${result.note ?? ""}`);
      }
    }),
  );
  return results;
}

mkdirSync(runRoot, { recursive: true });
if (opt.replay) {
  const all = await Promise.all(variants.map(async (variant) => ({ variant: variant.name, results: await replay(variant) })));
  for (const { variant, results } of all) {
    console.log(`\n${variant}: ${results.filter(({ pass }) => pass).length}/${results.length}`);
    for (const { id, pass, text } of results) console.log(`  ${pass ? "pass" : "FAIL"}  ${id}${pass ? "" : `\n        ${text.split("\n").slice(0, 3).join(" ").slice(0, 260)}`}`);
  }
} else {
  const wanted = opt.case?.split(",");
  const chosen = cases.filter(({ id }) => !wanted || wanted.includes(id));
  if (chosen.length === 0) throw new Error(`No such case. Cases: ${cases.map(({ id }) => id).join(", ")}`);
  // Trial by trial, variants side by side, so drift over time hits both alike.
  const jobs = [];
  for (let index = 0; index < Number(opt.trials); index++)
    for (const item of chosen)
      for (const variant of index % 2 === 0 ? variants : [...variants].reverse()) jobs.push(() => trial(item, variant, index));
  const results = await pool(jobs, Number(opt.concurrency));
  const summary = summarize(results, chosen.map(({ id }) => id), variants.map(({ name }) => name));
  writeFileSync(path.join(runRoot, "results.json"), JSON.stringify({ model: opt.model, results, summary }, null, 2));
  console.log(table(summary, variants.map(({ name }) => name)));
  console.log(`\nTranscripts: ${runRoot}`);
}
