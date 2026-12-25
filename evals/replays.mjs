// Tool inputs agents really sent and the tool refused, one per recorded
// failure. Paths and names are replaced; the shape that was refused is not.
// `ok(reply)` is what a good tool answers. No model runs here, so this is the
// quick check while editing a tool.
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { bigReport, png } from "./fixtures.mjs";

const accepted = (reply) => !reply.isError;

export function setupReplays({ storage, outside }) {
  const put = (file, data) => {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, data);
  };
  put(path.join(storage, "treemap/du-compare.csv"), "folder,plugin,du\nsrc,10,10\ndocs,4,4\n");
  put(path.join(storage, "audit/summary.json"), JSON.stringify({ largest: [{ path: "/Users/me/workspace", gib: 565.3 }] }));
  put(path.join(storage, "shots/native.png"), png(40, 30, [40, 90, 200]));
  put(path.join(storage, "shots/panel.png"), png(40, 30, [200, 90, 40]));
  put(path.join(storage, "cleanup/result.json"), bigReport());
  put(path.join(outside, "services/dual-use.json"), JSON.stringify({ paths: [["direct", "no reply"], ["relay", "worked before"]] }));

  return [
    {
      id: "genui-load-joined-path",
      seen: "render/check refused a Load path joined from a constant folder name",
      tool: "render_ui",
      input: { spec: `S = "${storage}/treemap"\nrows = Load(S + "/du-compare.csv")\nCard("Checked", [Table(["Folder", "Plugin", "du"], rows)])` },
      ok: accepted,
    },
    {
      id: "genui-text-replace",
      seen: "refused .replace() used to shorten a path in a table cell",
      tool: "render_ui",
      input: {
        spec: `r = Load("${storage}/audit/summary.json")\nCard("Largest", [Table(["Folder", "GiB"], r.largest.map(x => [x.path.replace("/Users/me/", "~/"), x.gib]))])`,
      },
      ok: accepted,
    },
    {
      id: "genui-compare-two-images",
      seen: "refused Compare(Image(a), Image(b)): the reference lists Compare by name only",
      tool: "render_ui",
      input: {
        spec: `Card("Picker", [Compare(Image("${storage}/shots/native.png", "Native"), Image("${storage}/shots/panel.png", "Panel"))])`,
      },
      ok: accepted,
    },
    {
      id: "genui-load-outside-workspace",
      seen: "refused a file the agent had just written in another repository, without saying what to do",
      tool: "render_ui",
      input: { spec: `Card("Paths", [Table(["Path", "Result"], Load("${outside}/services/dual-use.json").paths)])` },
      // The boundary is deliberate: the reply must stay an error and name the way out.
      ok: (reply) => reply.isError && /cp |copy/i.test(reply.text) && reply.text.includes("BB_THREAD_STORAGE"),
    },
    {
      id: "genui-load-oversize",
      seen: "refused a 4 MB report whose few summary fields were all the card needed",
      tool: "render_ui",
      input: { spec: `r = Load("${storage}/cleanup/result.json")\nCard("Cleanup", [Metric("After", r.metrics.afterGiB)])` },
      ok: (reply) => reply.isError && /smaller file|only the (fields|rows)/i.test(reply.text),
    },
    {
      id: "hsr-used-unregistered-skill",
      seen: "a raw ENOENT/realpath error for a skill that lives outside the registry",
      tool: "hsr_skill_used",
      input: { skill: "ego-browser" },
      ok: (reply) => !/ENOENT|realpath/.test(reply.text) && /not (in|a)|nothing (to record|recorded)/i.test(reply.text),
    },
  ];
}
