/** What a grader needs from Claude Code's stream-json output. */
export function readStream(text) {
  const tools = [];
  const byId = new Map();
  let final = "";
  let result = null;
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue;
    let event;
    try {
      event = JSON.parse(line);
    } catch {
      continue; // the last line of a killed session
    }
    if (event.type === "result") result = event;
    for (const part of Array.isArray(event.message?.content) ? event.message.content : []) {
      if (part.type === "tool_use") {
        const call = { name: part.name, input: part.input, text: "", isError: false };
        byId.set(part.id, call);
        tools.push(call);
      } else if (part.type === "tool_result" && byId.has(part.tool_use_id)) {
        const call = byId.get(part.tool_use_id);
        call.isError = part.is_error === true;
        call.text = typeof part.content === "string" ? part.content : (part.content ?? []).map((item) => item.text ?? "").join("\n");
      }
    }
  }
  if (typeof result?.result === "string") final = result.result;
  return {
    tools,
    final,
    finished: result !== null && result.is_error !== true,
    error: result?.is_error ? String(result.result ?? result.subtype).slice(0, 200) : null,
    cost: result?.total_cost_usd ?? 0,
    turns: result?.num_turns ?? 0,
  };
}

export function summarize(results, cases, variants) {
  return cases.map((id) => ({
    case: id,
    ...Object.fromEntries(
      variants.map((variant) => {
        const mine = results.filter((result) => result.case === id && result.variant === variant);
        const scored = mine.filter((result) => !result.invalid);
        const mean = (key) => (scored.length === 0 ? null : scored.reduce((sum, result) => sum + result[key], 0) / scored.length);
        return [
          variant,
          { pass: scored.filter(({ pass }) => pass).length, trials: scored.length, invalid: mine.length - scored.length, seconds: mean("seconds"), cost: mean("cost") },
        ];
      }),
    ),
  }));
}

export function table(summary, variants) {
  const cell = ({ pass, trials, invalid, seconds, cost }) =>
    `${pass}/${trials}${invalid ? ` (+${invalid} invalid)` : ""}${seconds === null ? "" : ` · ${Math.round(seconds)}s · $${cost.toFixed(2)}`}`;
  const total = (variant) => {
    const cells = summary.map((row) => row[variant]);
    return `${cells.reduce((sum, { pass }) => sum + pass, 0)}/${cells.reduce((sum, { trials }) => sum + trials, 0)}`;
  };
  return [
    `| Case | ${variants.join(" | ")} |`,
    `| --- |${variants.map(() => " --- |").join("")}`,
    ...summary.map((row) => `| ${row.case} | ${variants.map((variant) => cell(row[variant])).join(" | ")} |`),
    `| **Total** | ${variants.map((variant) => `**${total(variant)}**`).join(" | ")} |`,
  ].join("\n");
}
