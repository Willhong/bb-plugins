# Agent evals

Tests what an agent does with BB plugins: their tools, their instructions, and
guide files such as `AGENTS.md`. Every case comes from a failure found in real
agent transcripts. Sessions run in Claude Code (`claude -p`), so they use the
login or token Claude Code already has.

Two levels:

| Command | Runs | Takes |
| --- | --- | --- |
| `npm run replay` | Tool inputs that were refused in real sessions, sent straight to the tool. No model. | about 1 second |
| `npm run eval` | A real Claude Code session per case, from the kind of request that led to the failure. | about 20 seconds a session, 4 at a time |

## Setup

```sh
cd evals && npm install
# One folder holding the plugin checkouts, each with its dependencies:
#   bb-plugin-genui  bb-plugin-decisions  bb-plugin-hsr
export BB_PLUGINS_DIR=~/plugins
npm run replay
```

## Try a change

Point a second variant at a folder with your edited checkouts. Variants run
side by side, trial by trial, so a slow or odd moment hits both.

```sh
node run.mjs --replay --variant base=~/plugins --variant new=~/plugins-edited
node run.mjs --trials 5 --case shorten-paths,compare-screenshots \
  --variant base=~/plugins --variant new=~/plugins-edited
```

To test a guide file instead, give each variant its own:

```sh
node run.mjs --trials 5 --case crop-a-screenshot \
  --variant base=~/plugins,context=AGENTS.md --variant new=~/plugins,context=AGENTS.new.md
```

Options: `--model` (default `claude-opus-5-6`), `--concurrency` (4), `--timeout`
seconds per session (240), `--out` folder for transcripts (default
`~/.cache/bb-plugin-evals/<time>`), `--context` guide file for every variant.

Sessions that hit a limit or time out are listed as `invalid`, not as failures.
Results vary from run to run: compare at least 5 trials, and read the failing
transcripts (`stream.jsonl`, `tools.jsonl`) before trusting a difference.

## What is real and what is not

- Real: Claude Code, the plugin's own `server.ts`, tool descriptions, schemas,
  instructions, validation and error text. They load from the checkout on each
  run, so there is no copy to keep in step.
- Stand-ins: BB itself. `plugins.ts` uses the plugin SDK's fake host, and tools
  reach the session through an MCP server named `bb-bridge`, as in BB. The `bb`
  command is a stub that fails. Plugin instructions come in the order BB uses,
  without the rest of BB's system prompt.
- A session may write only in its run folder and the system's temporary folder
  (Claude Code's sandbox). When a token is in the environment it also gets an
  empty home folder.

## Add a case

1. Find the refused call or the user's correction in a transcript.
2. If a tool refused an input, add it to `replays.mjs`: same shape, with
   paths, names and data replaced.
3. Add a task to `cases/index.mjs`: `setup` writes its files, `prompt` asks what
   the user asked without hinting at the failure, `grade` checks tool calls and
   the final reply. Say in `seen` what went wrong.
4. Run it 5 times on the unchanged plugin. A case that never fails there does not
   reproduce the failure; keep it only as a guard against regressions.

`npm test` checks the graders.
