// `agentloops mcp`: the MCP protocol layer. Tools live in host.ts; each call is relayed to an open studio that hosts the same project file,
// or run on this process's own (headless) host.
import { existsSync, rmSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListResourcesRequestSchema, ListToolsRequestSchema, ReadResourceRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { refreshSkill } from "./connect.ts";
import { createHost, RANK, type Ctx } from "./host.ts";
import { linkRefs, MANUAL, REFS } from "./project.ts";
import { findStudio, studioFile } from "./sync.ts";

const INSTRUCTIONS = `Read the agentloops://manual resource first. If run_start or voice_reply returns status:waiting you are the agent for those voices: see "You are the agent" in agentloops://manual/pipelines.md. Edits are applied and saved even when the project is invalid: read the returned errors (path, message, fix) and keep going.

Rules:
1. Inspect first: project_get (summary:true) and score_view before editing a song you did not just create.
2. Respect existing ids and naming; upsert by id rather than adding near-duplicates.
3. Confirm with the user before destructive edits: removing channels, patterns, buses or arrangements, or rewriting a song you did not create. undo reverts the latest edit from anyone.

Gotchas:
- Every reply ends with a line "open project: <file>": edits go to that file. A restarted server opens its --project file again, not the last project_open, so check the line when a song has several project files. To export a file, give audio_export its path.
- A channel only sees what a bus emitted at an earlier barrier (the writer's start+len must be at or before the reader's start).
- loop.max is required and counts passes.
- A gate needs hold:"pass" to wait for a later verdict.
- sends omitted means Master; sends:[] means nowhere.
- Only final frames are read by default.
- script code is sandboxed (ctx, setTimeout and JS built-ins only; no fs, network, require or import; JSON-able results).

If a studio is open, studio_status says so and your calls are shared with it. After an edit the user should see, call studio_focus to show them.`;

export async function serve(o: { project?: string; scope: keyof typeof RANK; budget?: number }) {
  const host = createHost({ scope: o.scope, budget: o.budget });
  if (o.project) try { refreshSkill(dirname(resolve(o.project))); } catch {} // stale skill after an upgrade; never blocks startup
  if (o.project) try { host.open(o.project); } catch (e: any) { console.error(`agentloops mcp: cannot open ${o.project}: ${e.message}`); }
  const allowed = host.tools.filter((t) => RANK[t.scope as keyof typeof RANK] <= RANK[o.scope]);
  const LOCAL = new Set(["project_create", "project_open"]); // these pick which file THIS process works on; a studio's file is fixed

  const current = () => host.st?.file ?? (o.project ? resolve(o.project) : null);
  let fresh = !!host.st; // nothing answered yet: the agent may still believe in a project_open from before a restart
  /** the last line of every reply: which file the tools work on (a result can't say it itself: project_get is the song, score_view is text) */
  const openLine = (name: string, ok: boolean) => {
    const file = current(), note = fresh && !(ok && LOCAL.has(name)) ? " (this server just started and opened its --project file; if you had another project open, project_open it again)" : "";
    fresh = false;
    return { type: "text", text: `open project: ${file && (host.st || findStudio(file)) ? file : "none"}${note}` };
  };

  /** Relay to the studio hosting our project file, else run here. A stale studio.json (dead pid, refused connection) is ignored and deleted. */
  async function dispatch(name: string, args: any, ctx: Ctx, client: string) {
    let file = current();
    if (name === "audio_export" && args.path && typeof args.path === "string") { const { path, ...rest } = args; file = resolve(path); args = rest; } // another song: its own studio, or a throwaway one, renders it; the open project stays
    const info = file && !LOCAL.has(name) ? findStudio(file) : null;
    if (info) {
      const res = await fetch(`http://127.0.0.1:${info.port}/api/tool`, {
        method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${info.token}` }, signal: ctx.signal,
        body: JSON.stringify({ name, args, client, scope: o.scope, budget: host.cap }), // the studio enforces our scope and budget too
      }).catch((e) => { if (ctx.signal.aborted) throw e; });
      if (res) {
        if (!res.ok || !res.body) throw new Error(`the studio refused the call (HTTP ${res.status}): restart this MCP server or the studio`);
        let buf = "", last: any;
        const take = (line: string) => { if (!line) return; const m = JSON.parse(line); if (m.progress !== undefined) ctx.progress(m.progress); else last = m; };
        for await (const chunk of res.body as any) { buf += Buffer.from(chunk).toString(); const lines = buf.split("\n"); buf = lines.pop()!; lines.forEach(take); }
        take(buf);
        if (!last) throw new Error("the studio closed the connection before answering");
        if ("error" in last) throw new Error(last.error);
        return last.result;
      }
      rmSync(studioFile(dirname(file!)), { force: true }); // ponytail: could delete a studio that started a moment ago; it rewrites the file on its next start
    }
    if (file && name === "audio_export") { // audio needs a browser: a studio with no window serves the page headless Chromium renders, then closes
      if (!existsSync(file)) throw new Error(`no project file at ${file}`); // a studio would start a new song there
      const { studio } = await import("./studio.ts");
      const s = await studio({ file, port: 0, unlisted: true });
      try { return await s.host.call(name, args, ctx); } finally { await s.close(); }
    }
    return host.call(name, args, ctx);
  }

  const server = new Server({ name: "agentloops", version: "0.0.1" }, { capabilities: { tools: {}, resources: {} }, instructions: INSTRUCTIONS });
  // hints for clients that auto-approve: read tools change nothing; an edit can be undone, except writing audio files and dropping the undo stack
  const annotations = (t: { name: string; scope: string }) => t.scope === "read" ? { readOnlyHint: true } : { readOnlyHint: false, destructiveHint: t.scope !== "edit" || ["audio_export", "project_open"].includes(t.name) };
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: allowed.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema, annotations: annotations(t) })) }));
  server.setRequestHandler(CallToolRequestSchema, async (req, extra) => {
    const name = req.params.name;
    try {
      if (!allowed.some((x) => x.name === name)) throw new Error(`unknown tool '${name}' (scope ${o.scope})`);
      const client = server.getClientVersion()?.name ?? "unknown", token = extra._meta?.progressToken;
      let n = 0;
      const progress = token == null ? () => {} : (message: string) => { extra.sendNotification({ method: "notifications/progress", params: { progressToken: token, progress: ++n, message } }).catch(() => {}); };
      const out = await dispatch(name, req.params.arguments ?? {}, { source: `mcp:${client}`, signal: extra.signal, progress, scope: o.scope, budget: host.cap ?? undefined }, client);
      return { content: [{ type: "text", text: typeof out === "string" ? out : JSON.stringify(out) }, openLine(name, true)] };
    } catch (e: any) { return { isError: true, content: [{ type: "text", text: e.message }, openLine(name, false)] }; }
  });
  const docs: Record<string, string> = { "agentloops://manual": linkRefs(MANUAL, "agentloops://manual/"), ...Object.fromEntries(Object.entries(REFS).map(([f, t]) => [`agentloops://manual/${f}`, t])) };
  server.setRequestHandler(ListResourcesRequestSchema, async () => ({ resources: [
    { uri: "agentloops://manual", name: "AgentLoops manual", mimeType: "text/markdown", description: "The song format, the tools, the studio and how to write a song" },
    ...Object.keys(REFS).map((f) => ({ uri: `agentloops://manual/${f}`, name: f, mimeType: "text/markdown", description: "A reference file the manual links to" })),
  ] }));
  server.setRequestHandler(ReadResourceRequestSchema, async (req) => {
    const text = docs[req.params.uri];
    if (text === undefined) throw new Error(`unknown resource ${req.params.uri}`);
    return { contents: [{ uri: req.params.uri, mimeType: "text/markdown", text }] };
  });
  await server.connect(new StdioServerTransport());
}
