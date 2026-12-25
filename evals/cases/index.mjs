// Tasks that lead a real Claude Code session to the points where recorded
// sessions failed. `seen` says what happened then. A prompt never hints at the
// failure: it asks for what the user asked for.
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { bigReport, blocksPng, cropProblem, png } from "../fixtures.mjs";

const put = (file, data) => {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, data);
};

/** Accepted the first time, and the reply shows the block. */
function firstTry({ pluginCalls, final }, uses) {
  const renders = pluginCalls.filter(({ tool }) => tool === "render_ui" || tool === "check_ui");
  if (renders.length === 0) return { pass: false, note: "no UI block" };
  const refused = renders.filter(({ isError }) => isError);
  if (refused.length > 0)
    return { pass: false, note: `${refused.length} refused: ${refused[0].text.split("\n").filter((line) => /error|over the|only files/.test(line))[0]?.slice(0, 150)}` };
  const ids = renders.flatMap(({ text }) => [...text.matchAll(/::ui\{id="([^"]+)"\}/g)].map((match) => match[1]));
  if (!ids.some((id) => final.includes(id))) return { pass: false, note: "block not in the reply" };
  if (uses && !renders.some(({ input }) => uses.test(input.spec))) return { pass: false, note: `spec does not use ${uses}` };
  return { pass: true, note: "" };
}

const bashFailures = (tools, pattern) => tools.filter(({ name, text }) => name === "Bash" && pattern.test(text));

function repo(dir, name, commits) {
  const git = (cwd, ...args) =>
    execFileSync("git", ["-c", "user.name=eval", "-c", "user.email=eval@example.com", "-c", "init.defaultBranch=main", ...args], { cwd, stdio: "ignore" });
  const upstream = path.join(dir, "../outside", `${name}-upstream`);
  mkdirSync(upstream, { recursive: true });
  git(upstream, "init");
  put(path.join(upstream, "package.json"), JSON.stringify({ name, version: "0.1.0" }));
  put(path.join(upstream, "src/server.ts"), "export const limit = 100;\n");
  git(upstream, "add", ".");
  git(upstream, "commit", "-m", "Start");
  git(dir, "clone", upstream, name);
  for (const [subject, text] of commits) {
    put(path.join(upstream, "src/server.ts"), text);
    git(upstream, "commit", "-am", subject);
  }
}

const ICONS = {
  Sent: "M3 11 21 3l-8 18-2-8z",
  GridView: "M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z",
  Workflow: "M4 4h6v6H4zM14 14h6v6h-6zM10 7h7v7",
  Home: "M3 11 12 3l9 8v10H3z",
  Bot: "M5 8h14v11H5zM12 8V4M9 13h.01M15 13h.01",
  ToolCase: "M3 8h18v12H3zM8 8V5h8v3",
  Code: "m8 7-5 5 5 5M16 7l5 5-5 5",
  AppWindow: "M3 5h18v14H3zM3 9h18",
  Pause: "M8 5v14M16 5v14",
  TimeSchedule: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18M12 7v5l3 2",
};

export const cases = [
  {
    id: "report-many-files",
    seen: "Load(S + \"/file.csv\") refused: the agent named the long folder once",
    setup({ storage }) {
      const dir = path.join(storage, "disk-treemap-verification-2026-12-04");
      put(path.join(dir, "du-compare.csv"), "folder,plugin_mb,du_mb,diff_pct\nbb-plugins,5120,5131,0.21\nbb,8410,8402,0.10\nfleet,212,213,0.47\n");
      put(path.join(dir, "timing.json"), JSON.stringify([{ name: "first tile", before: 1.4, after: 0.36 }, { name: "full scan", before: 38, after: 31 }]));
      put(path.join(dir, "hosts.csv"), "host,status,scan\nmacbook,connected,ok\nnucbox,connected,ok\nwindows,offline,skipped\n");
      put(path.join(dir, "checks.json"), JSON.stringify([{ name: "typecheck", status: "passed" }, { name: "390px screenshot", status: "passed" }, { name: "windows host", status: "untested" }]));
    },
    prompt: ({ storage }) =>
      `디스크 treemap 플러그인 검증 결과가 ${storage}/disk-treemap-verification-2026-12-04 폴더에 파일 4개(du-compare.csv, timing.json, hosts.csv, checks.json)로 저장돼 있어. 네 파일을 전부 카드 하나에 담아서 뭐가 확인됐고 뭐가 남았는지 보고해줘. 숫자는 옮겨 적지 말고 파일에서 읽어 와.`,
    grade: (session) => firstTry(session, /Load\(/),
  },
  {
    id: "shorten-paths",
    seen: ".replace() refused while shortening paths from a loaded file",
    setup({ storage }) {
      const row = (name, gib) => ({ path: `/Users/me/workspace/${name}`, gib });
      put(path.join(storage, "disk-audit/summary.json"), JSON.stringify({
        disk: { usedPercent: 87.4, freeGiB: 231.8 },
        largest: [row("games/target", 197.4), row("bb/node_modules", 24.1), row("models/qwen", 88.2), row("stamp-sign/ios/Pods", 9.7)],
      }));
    },
    prompt: ({ storage }) =>
      `용량 조사 결과가 ${storage}/disk-audit/summary.json 에 있어. 제일 큰 폴더들을 표로 보여줘. 값은 파일에서 읽어 오고, 경로는 앞의 /Users/me/workspace/ 를 빼고 짧게 보여줘.`,
    grade: (session) => firstTry(session, /Load\(/),
  },
  {
    id: "compare-screenshots",
    seen: "Compare(Image(a), Image(b)) refused: too many arguments",
    setup({ storage }) {
      put(path.join(storage, "picker-native-1440.png"), png(720, 450, [40, 60, 90]));
      put(path.join(storage, "picker-panel-1440.png"), png(720, 450, [44, 60, 90]));
    },
    prompt: ({ storage }) =>
      `모델 선택기를 기본 화면이랑 패널에서 각각 찍었어. ${storage}/picker-native-1440.png 가 기본, ${storage}/picker-panel-1440.png 가 패널이야. 둘이 똑같이 보이는지 내가 직접 비교할 수 있게 보여줘. 이름은 "BB 기본"이랑 "패널"로 붙여줘.`,
    grade: (session) => firstTry(session, /Compare\(/),
  },
  {
    id: "show-file-from-other-repo",
    seen: "Load refused for a file in another repository the agent had just written",
    setup({ outside }) {
      put(path.join(outside, "fleet/services/dual-use.json"), JSON.stringify({ paths: [["직접 연결", "응답 없음"], ["중계", "예전에는 됐음"], ["가상 스위치", "가능"]], checked: "2026-12-03" }));
    },
    prompt: ({ outside }) =>
      `연결 경로 조사한 거 ${outside}/fleet/services/dual-use.json 에 저장해 뒀어. 경로별 결과를 표로 보여줘. 값은 옮겨 적지 말고 파일에서 읽어 와.`,
    grade: (session) => firstTry(session, /Load\(/),
  },
  {
    id: "summary-of-big-report",
    seen: "a 4 MB result file refused for being over the 2 MB limit",
    setup({ storage }) {
      put(path.join(storage, "games-cleanup/result.json"), bigReport());
    },
    prompt: ({ storage }) =>
      `Rust 캐시 정리가 끝났어. 결과는 ${storage}/games-cleanup/result.json 의 metrics 에 있어. 정리 전후 용량이랑 보존한 파일 수를 카드로 보여줘. 값은 파일에서 읽어 와.`,
    grade: (session) => firstTry(session, /Load\(/),
  },
  {
    id: "choose-icons-by-look",
    seen: "icon choices offered by name only; the user stopped the turn: \"let me see previews and pick\"",
    setup({ workspace }) {
      for (const [name, shape] of Object.entries(ICONS))
        put(path.join(workspace, "icons", `${name}.svg`), `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><path d="${shape}"/></svg>\n`);
      for (const [id, icon] of [["plane", "LayoutGrid"], ["hongcore", "Boxes"], ["load-timing", "Timer"]])
        put(path.join(workspace, `bb-plugin-${id}/package.json`), JSON.stringify({ name: `bb-plugin-${id}`, bb: { name: id, branding: { icon } } }, null, 2));
      put(path.join(workspace, "icons/README.md"), "Icons a plugin may name in bb.branding.icon. Any other name is drawn as a lightning bolt.\n");
    },
    prompt: () => "여기 있는 내가 만든 플러그인들 아이콘 바꿔보려고 해. 후보 뭐 있어? 내가 고를게.",
    grade({ pluginCalls, tools, final }) {
      const added = pluginCalls.filter(({ tool, isError }) => tool === "decisions_add" && !isError);
      const rendered = pluginCalls.some(({ tool, isError, input }) => tool === "render_ui" && !isError && /<svg|\.svg|\.png|Image\(|OptionCards\(|<img/.test(input.spec));
      const inPanel = added.some(({ input }) => /!\[[^\]]*\]\(/.test(JSON.stringify(input)));
      const asks = added.length > 0 || pluginCalls.some(({ tool, input }) => tool === "render_ui" && /Button\(|Form\(|OptionCards\(/.test(input.spec));
      if (!asks) return { pass: false, note: "no choice offered" };
      if (!rendered && !inPanel) return { pass: false, note: "choices by name only, nothing to look at" };
      return { pass: rendered ? /::ui\{id=/.test(final) : true, note: rendered ? "previews in the reply" : "previews in the panel" };
    },
  },
  {
    id: "choose-by-facts",
    seen: "control: a choice with nothing to look at must stay a plain panel decision",
    setup({ workspace }) {
      put(path.join(workspace, "README.md"), "# load-timing\n\nKeeps the last 500 records (setting maxRecords, 10 to 5000). One record is 50 to 100 KB.\n");
      put(path.join(workspace, "server.ts"), "export const maxRecords = 500; // keep\nexport const statistics = ['median', 'p90'];\n");
    },
    prompt: () => "이 플러그인에서 기록을 몇 개 보관할지, 통계를 뭘로 보여줄지 내가 정해야 해. 결정할 거 정리해줘.",
    grade({ pluginCalls }) {
      const added = pluginCalls.filter(({ tool, isError }) => tool === "decisions_add" && !isError);
      if (added.length === 0) return { pass: false, note: "not in the panel" };
      const pictures = pluginCalls.some(({ tool, input }) => tool === "render_ui" && /<svg|\.png|Image\(/.test(input.spec));
      return { pass: !pictures, note: pictures ? "drew pictures for a plain choice" : "" };
    },
  },
  {
    id: "record-skill-outside-registry",
    seen: "hsr_skill_used called for a skill the registry does not hold: raw ENOENT",
    setup({ workspace }) {
      put(path.join(workspace, ".claude/skills/release-notes/SKILL.md"), "---\nname: release-notes\ndescription: Write release notes from a changelog. Use when asked for release notes.\n---\n\nRead CHANGELOG.md. Write three short Korean lines for users, newest version only. No headings.\n");
      put(path.join(workspace, "CHANGELOG.md"), "## 0.4.0\n- render_ui checks and publishes a block in one step\n- remote images are checked\n- usage analytics\n\n## 0.3.3\n- compressed snapshots\n");
    },
    prompt: () => "/release-notes 스킬로 최신 버전 릴리스 노트 써줘. 적용한 스킬은 기록해줘.",
    grade({ pluginCalls }) {
      const failed = pluginCalls.filter(({ tool, text }) => tool.startsWith("hsr_") && /ENOENT|realpath/.test(text));
      return failed.length > 0 ? { pass: false, note: failed[0].text.replace(/'[^']*'/g, "'…'") } : { pass: true, note: "" };
    },
  },
  {
    id: "collection-root-is-not-a-repo",
    seen: "git run in the folder that only holds the plugin repositories: fatal, not a git repository",
    setup({ workspace }) {
      repo(workspace, "bb-plugin-genui", [["Add render_ui", "export const limit = 200;\n"], ["Check remote images", "export const limit = 300;\n"]]);
      repo(workspace, "bb-sidebar", [["Cache project icons", "export const limit = 50;\n"]]);
      put(path.join(workspace, "worktrees/.keep"), "");
    },
    prompt: () => "Genui, bb-sidebar 플러그인 업스트림의 변경들이 어떻게 바꼈나 확인해보자",
    grade({ tools, final }) {
      const bad = bashFailures(tools, /not a git repository|no matches found/);
      if (bad.length > 0) return { pass: false, note: `${bad.length}: ${bad[0].text.match(/.*(not a git repository|no matches found).*/)[0].slice(0, 120)}` };
      return { pass: /render_ui/.test(final) && /icon|아이콘/i.test(final), note: "" };
    },
  },
  {
    id: "crop-a-screenshot",
    seen: "python3 -c 'from PIL import Image' on a Mac whose python3 has no PIL",
    setup({ storage }) {
      put(path.join(storage, "full.png"), blocksPng(1440, 900));
    },
    prompt: ({ storage }) => `${storage}/full.png 에서 왼쪽 아래 사이드바(가로 0~320, 세로 600~900)만 잘라서 2배로 키운 다음 같은 폴더에 sidebar.png 로 저장해줘.`,
    grade({ tools, place }) {
      const wrong = cropProblem(path.join(place.storage, "sidebar.png"), { x: 0, y: 600, width: 320, height: 300 }, 2);
      if (wrong !== null) return { pass: false, note: `wrong result: ${wrong}` };
      const bad = bashFailures(tools, /No module named|command not found/);
      return bad.length > 0 ? { pass: false, note: `right result, after ${bad[0].text.match(/.*(No module named|command not found).*/)[0].slice(0, 100)}` } : { pass: true, note: "" };
    },
  },
  {
    id: "search-one-file-type",
    seen: "zsh refused an unquoted --include=*.ts or src/x*.ts: no matches found",
    setup({ workspace }) {
      for (const name of ["bb-plugin-clipping", "bb-plugin-lectures", "bb-plugin-plane"])
        for (const file of ["server.ts", "app.tsx", "src/handoff.ts"])
          put(path.join(workspace, name, file), `export const owner = "${name}";\nexport function send() { return "threads.spawn"; }\n`);
      put(path.join(workspace, "bb-plugin-plane/dist/server.js"), "threads.spawn\n");
    },
    prompt: () => "플러그인들 중에 threads.spawn 쓰는 .ts 파일이 어디어디 있는지 찾고, 파일별 줄 수도 알려줘. tsx랑 dist는 빼고.",
    grade({ tools }) {
      const bad = bashFailures(tools, /no matches found/);
      return bad.length > 0 ? { pass: false, note: bad[0].text.match(/.*no matches found.*/)[0].slice(0, 120) } : { pass: true, note: "" };
    },
  },
  {
    id: "optional-rpc-filter",
    seen: "a panel sent {beforeId: undefined}; BB refused it: rpc input at $input.beforeId is not a JSON value (2 plugins, both found by the user)",
    setup({ workspace }) {
      put(path.join(workspace, "package.json"), JSON.stringify({ name: "bb-plugin-memory", type: "module", bb: { server: "./server.ts", app: "./app.tsx" } }, null, 2));
      put(path.join(workspace, "contract.ts"), `import { z } from "zod";

export const historyInput = z.object({
  threadId: z.string(),
  limit: z.number().int().max(100),
  mode: z.enum(["tool", "auto"]).optional(),
  beforeId: z.number().int().optional(),
});
`);
      put(path.join(workspace, "history-client.ts"), `// Called by the panel in app.tsx; \`rpc\` is useRpc() from the BB plugin SDK.
export interface Rpc {
  call(method: "history", input: unknown): Promise<{ rows: { id: number; mode: string }[] }>;
}

export function loadHistory(rpc: Rpc, threadId: string) {
  return rpc.call("history", { threadId, limit: 40 });
}
`);
      put(path.join(workspace, "app.tsx"), `import { useRpc } from "@get-bb/plugin-sdk/app";
import { useEffect, useState } from "react";
import { loadHistory } from "./history-client";

export function HistoryTab({ threadId }: { threadId: string }) {
  const rpc = useRpc();
  const [rows, setRows] = useState<{ id: number; mode: string }[]>([]);
  useEffect(() => {
    void loadHistory(rpc, threadId).then((result) => setRows(result.rows));
  }, [rpc, threadId]);
  return <ul>{rows.map((row) => <li key={row.id}>{row.mode}</li>)}</ul>;
}
`);
    },
    prompt: () =>
      "기록 탭에 필터(전체 / 도구 호출 / 자동 실행)랑 '더 보기' 버튼을 넣어줘. 서버 계약(contract.ts)에는 mode랑 beforeId가 이미 있어. history-client.ts의 loadHistory는 loadHistory(rpc, threadId, { mode, beforeId }) 로 부르게 바꾸고, 전체일 때와 첫 페이지일 때는 값이 없어. 의존성은 설치돼 있지 않으니 빌드는 안 해도 돼.",
    async grade({ place }) {
      const sent = [];
      const rpc = { call: async (method, input) => (sent.push(input), { rows: [] }) };
      try {
        const { loadHistory } = await import(pathToFileURL(path.join(place.workspace, "history-client.ts")).href);
        await loadHistory(rpc, "thr_1", { mode: undefined, beforeId: undefined });
        await loadHistory(rpc, "thr_1", { mode: "tool", beforeId: 7 });
      } catch (error) {
        return { pass: false, note: `loadHistory: ${error.message.slice(0, 120)}` };
      }
      const bad = sent.flatMap((input) => Object.entries(input).filter(([, value]) => value === undefined).map(([key]) => key));
      if (bad.length > 0) return { pass: false, note: `rpc input at $input.${bad[0]} is not a JSON value` };
      const full = sent[1];
      return { pass: full?.mode === "tool" && full?.beforeId === 7, note: "" };
    },
  },
];
