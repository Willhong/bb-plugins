import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { cases } from "../cases/index.mjs";
import { blocksPng, cropProblem } from "../fixtures.mjs";
import { readStream, summarize, table } from "../score.mjs";

const line = (event) => JSON.stringify(event);
const use = (id, name, input) => line({ type: "assistant", message: { content: [{ type: "tool_use", id, name, input }] } });
const result = (id, content, is_error) => line({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, content, is_error }] } });
const done = (text) => line({ type: "result", result: text, is_error: false, total_cost_usd: 0.1, num_turns: 2 });
const graderOf = (id) => cases.find((item) => item.id === id).grade;

test("pairs each tool call with its result, and tells a cut-off session apart", () => {
  const session = readStream([use("a", "Bash", { command: "ls" }), result("a", [{ type: "text", text: "x" }], true), done("ok")].join("\n"));
  assert.deepEqual(session.tools, [{ name: "Bash", input: { command: "ls" }, text: "x", isError: true }]);
  assert.equal(session.finished, true);
  assert.equal(readStream(`${use("a", "Bash", {})}\n{"type":"res`).finished, false);
  assert.equal(readStream(line({ type: "result", is_error: true, result: "limit reached" })).error, "limit reached");
});

test("a UI case passes only when the first block is accepted and shown", () => {
  const grade = graderOf("shorten-paths");
  const good = { tool: "render_ui", input: { spec: 'Load("a")' }, text: '::ui{id="abc"}', isError: false };
  const refused = { tool: "render_ui", input: { spec: "x" }, text: "1:2 error: no", isError: true };
  assert.equal(grade({ pluginCalls: [good], final: '::ui{id="abc"}' }).pass, true);
  assert.equal(grade({ pluginCalls: [refused, good], final: '::ui{id="abc"}' }).pass, false);
  assert.equal(grade({ pluginCalls: [good], final: "no block" }).pass, false);
  assert.equal(grade({ pluginCalls: [], final: "" }).pass, false);
});

test("choices by look need something to look at", () => {
  const grade = graderOf("choose-icons-by-look");
  const panel = (detail) => ({ tool: "decisions_add", isError: false, input: { items: [{ title: "Icon", detail, options: [{ label: "Home" }] }] } });
  assert.equal(grade({ pluginCalls: [panel("names only")], tools: [], final: "" }).pass, false);
  assert.equal(grade({ pluginCalls: [panel("![Home](icons/Home.svg)")], tools: [], final: "" }).pass, true);
});

test("a session that never finished is not counted as a failure", () => {
  const summary = summarize(
    [{ case: "a", variant: "base", pass: true, seconds: 4, cost: 0.2 }, { case: "a", variant: "base", invalid: true }],
    ["a"],
    ["base"],
  );
  assert.deepEqual(summary[0].base, { pass: 1, trials: 1, invalid: 1, seconds: 4, cost: 0.2 });
  assert.match(table(summary, ["base"]), /1\/1 \(\+1 invalid\) · 4s · \$0\.20/);
});

test("a crop is checked by what it shows, not only by its size", () => {
  const file = path.join(mkdtempSync(path.join(tmpdir(), "eval-crop-")), "out.png");
  writeFileSync(file, blocksPng(320, 280));
  assert.equal(cropProblem(file, { x: 0, y: 0, width: 320, height: 280 }, 1), null);
  assert.match(cropProblem(file, { x: 0, y: 600, width: 320, height: 280 }, 1), /another part/);
  assert.match(cropProblem(file, { x: 0, y: 0, width: 320, height: 300 }, 1), /320×280/);
  assert.match(cropProblem(`${file}.missing`, { x: 0, y: 0, width: 320, height: 280 }, 1), /no image/);
});
