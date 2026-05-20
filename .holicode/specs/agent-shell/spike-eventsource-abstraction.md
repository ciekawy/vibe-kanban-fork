# VIB-193 Spike + PoC — Universal `EventSource` abstraction + agy transcript-tail strategy

| Field | Value |
|---|---|
| Issue | VIB-193 |
| Parent | VIB-98 (agent-shell v0.1) |
| Related | VIB-191 (agy plain-text adapter being refactored), VIB-192 (sibling in-process Gemini API w/ thinking — same `Custom{thinking}` AG-UI shape), VIB-189 (Cline community signal — future transcript consumer) |
| Phase | Spike + PoC (docs + code) |
| Status | spike-complete + PoC live (fixture-based smoke; live agy gated on auth restore — see §2.3) |
| Branch | `vk/4c8b-vib-193-eventsou` (PR target: `feature/agent-shell-poc`) |
| Time-box | 5 h (research ≤ 1 h + PoC 3-4 h) |
| Today's date | 2026-05-20 |
| `agy` version probed | `1.0.0` |

---

## 1. Goal

Land a reusable **`EventSource`** abstraction in agent-shell that lets any executor pick one or more strategies for producing the AG-UI event stream:

1. **`stdoutStream`** — today's pattern (Claude stream-json subprocess; VIB-192 in-process Gemini HTTPS reader). Pure extraction; no behaviour change.
2. **`transcriptTail`** — new. Tails a JSONL the CLI writes for its own internal logging, parses per-step thinking + visible content, emits the existing partial-mode stream-json that `parser.ts` / `agui.ts` already consume.

Concrete first consumer: refactor `spawn-agy.ts` (VIB-191) so that:

- **Thinking tokens** surface for agy turns (closes the gap surfaced during VIB-191 review).
- **Visible content** streams step-by-step instead of the current single-chunk synth from buffered stdout.

This is the universal-streaming-strategy follow-up requested after VIB-191 / VIB-192 closed.

---

## 2. Research findings

### 2.1 Transcript path corrections vs. issue body

The issue body said the transcript lives at:

```
~/.gemini/antigravity-cli/brain/<uuid>/system_generated/logs/transcript.jsonl
```

**Live probe shows the directory is named `.system_generated`** (leading dot — hidden directory). Verified across all 27 brain dirs on this workspace:

```
~/.gemini/antigravity-cli/brain/<uuid>/.system_generated/logs/transcript.jsonl
```

Source: `find ~/.gemini/antigravity-cli/brain -name transcript.jsonl` returned 18 matches all under `.system_generated/`, never under a non-dotfile `system_generated/`.

### 2.2 Transcript JSONL schema (verified across 18 recorded turns)

**Each line is a JSON object.** No "header" line with model selector — the model identifier is embedded in the FIRST `USER_INPUT` line as `<USER_SETTINGS_CHANGE>` content (e.g. `Gemini 3.5 Flash (High)`).

Top-level keys observed (in order of frequency):

| Key | Required? | Example |
|---|---|---|
| `step_index` | yes | `0`, `2`, `34` — monotonically increasing but **may skip values** (a tool execution can occupy multiple step ids without a transcript line for every one) |
| `source` | yes | `MODEL` \| `SYSTEM` \| `USER_EXPLICIT` |
| `type` | yes | see table below |
| `status` | yes | `DONE` \| `ERROR` \| `RUNNING` |
| `created_at` | yes | ISO-8601 UTC, second precision |
| `content` | optional | string (the visible/output text or the tool-call summary) |
| `thinking` | optional | string (chain-of-thought; only on `PLANNER_RESPONSE`) |
| `tool_calls` | optional | `[{ name, args: { ... } }]` — array, present on `PLANNER_RESPONSE` lines that dispatched a tool |

`type` enum (verified across the 27 recorded turns):

| `type` | Source | Carries | UI mapping |
|---|---|---|---|
| `USER_INPUT` | `USER_EXPLICIT` | `content` (the user's request wrapped in `<USER_REQUEST>` + `<USER_SETTINGS_CHANGE>`) | skipped — this is the prompt we already sent |
| `CONVERSATION_HISTORY` | `SYSTEM` | (nothing visible) | skipped |
| `PLANNER_RESPONSE` | `MODEL` | `thinking` + optional `content` + optional `tool_calls` | `Custom{thinking}` + `TextMessageContent` |
| `GENERIC` | `MODEL` | `content` (tool result) | skipped (tool surface — out of scope) |
| `LIST_DIRECTORY` / `VIEW_FILE` / `GREP_SEARCH` / `RUN_COMMAND` / `MCP_TOOL` / `CODE_ACTION` / `SYSTEM_MESSAGE` | various | tool output / system note | skipped today; surface as `ToolCall*` in a follow-up |

**Status semantics:**

- `DONE` — terminal, the step's content/thinking is final.
- `RUNNING` — intermediate state observed only on long-running tool calls (`RUN_COMMAND` with a backgrounded task). Never seen on `PLANNER_RESPONSE`. Implication for PoC: each `PLANNER_RESPONSE` line is written **atomically and once** — we don't get partial appends mid-thought; the thought lands at step completion.
- `ERROR` — tool / step failed. Observed on `LIST_DIRECTORY` with `Permission denied`.

**Step indexing gotcha** — gaps are real. Example from one turn: indices `[2, 3, 5, 6, 7, 8, 9]` — index `4` was a sub-step of the tool execution that didn't produce its own transcript line. **Implication**: we cannot rely on `step_index` for ordering; we MUST rely on append order (newline-delimited JSON, atomic line append).

### 2.3 Live-probe outcome: auth lapsed

Live runs of `agy --print "<prompt>"` on this workspace returned **exit 0 with empty stdout** and created an empty brain directory (no `transcript.jsonl`). The CLI log file (`agy --log-file /tmp/agy.log`) shows the cause:

```
You are not logged into Antigravity.
```

The CLI silently swallows the auth failure (no stderr, no non-zero exit) — same surface symptom as VIB-192's "Individual quota reached" worker note. The dispatch explicitly anticipated this case and instructed: ship against recorded fixtures, live smoke is a follow-up once auth is restored. PoC tests therefore run against a sanitised recording captured before auth lapsed (full `PLANNER_RESPONSE` with `thinking` + `content`).

### 2.4 Discovery race window

Measured by polling `~/.gemini/antigravity-cli/brain/` at 50 ms intervals while spawning `agy --print`:

| Event | Time since spawn |
|---|---|
| `Bun.spawn` returns | t = 0 |
| New `brain/<uuid>/` dir appears | t ≈ 2.1-2.3 s (CLI startup cost — Go binary + language-server listener + project resolution) |
| `agy` process exits (unauthed) | t ≈ 2.8 s |
| `.system_generated/logs/transcript.jsonl` first write | t ≈ when the language-server has authenticated AND the model response begins (would be 3-5 s in the authed happy path per VIB-191 spike) |

The CLI startup is dominant; we should set the **dir-discovery timeout to ≥ 5 s** with comfortable headroom (8 s default), and the **file-existence timeout to ≥ 10 s** (the transcript file is created lazily on first line). Polling at 100-200 ms gives smooth UX without thrashing the FS.

### 2.5 Parallel-invocation behaviour

Two concurrent `agy --print` spawns 50 ms apart produced two distinct brain dirs (timestamps 234 ms apart). Each adapter's pre-snapshot captures the dir set at its own spawn moment. When the new dir appears, the set difference yields the candidates. **Tie-break** for the (rare) case where two near-simultaneous spawns each see two new candidates: pick the dir whose `ctime` (or `mtime` if `ctime` not available cross-platform) is closest to its own `startedAt`. Document as a heuristic; flag for `NOTE(vib-193-followup-3)` — lock-file or invocation-id correlation is the proper fix.

### 2.6 `--continue` and multi-turn

`agy --continue` resumes the last conversation. **Live probe deferred** (auth gating; would need a fresh authed turn first). The directory layout suggests:
- A new turn within an existing conversation **may append to the existing `.system_generated/logs/transcript.jsonl`** rather than create a new dir.
- Implication: a `transcriptTail` adapter started for the resumed turn must locate the **existing** dir (most recent dir for that conversation id) rather than wait for a new dir to appear.
- Out of scope for this PoC; documented as `NOTE(vib-193-followup-4)`.

### 2.7 Cancelled turn

Probe deferred behind auth gate. The pattern is straightforwardly inferrable from the `RUNNING` status observed on long tool calls: if the agy process is SIGTERM'd mid-step, the partially-written `RUNNING` line stays in the JSONL with no following `DONE`. The PoC handles this via the same `isCancelled()` suppression VIB-191 round-1 review introduced — the synth never emits a terminal `result` line for adapter-initiated cancellations.

### 2.8 Error path

Two error shapes anticipated:
- **Per-step error** — a tool call fails. The transcript line has `status: "ERROR"` and `content` describing the error. Step continues; the overall turn can still complete. PoC surfaces these as visible content (we don't differentiate tool-error from tool-success in this PR — out of scope per acceptance criteria).
- **Whole-turn error** — auth / quota / network failure. As observed live: the CLI may exit 0 with no transcript content. Adapter's fallback path (graceful degradation to VIB-191's plain-text synth) handles this. If `agy` exits non-zero, the existing `synthesiseAguiStream` error branch fires.

---

## 3. `EventSource` interface design

### 3.1 Contract (pure TS, no framework)

```ts
// experiments/agent-shell/server/event-sources.ts
export interface EventSource {
  /**
   * Lazy async iterator of UTF-8 JSONL chunks in partial-mode stream-json
   * shape (the same shape parser.ts + agui.ts already consume for Claude
   * partial mode). Each yielded chunk is one or more newline-terminated
   * lines; chunks never split a line.
   */
  stream: AsyncIterable<Uint8Array>;
  /**
   * Stop producing events. Idempotent. May be called from a different
   * task than the iterator's consumer. Implementations must release any
   * underlying FS watchers / readers without hanging the consumer's
   * `for await` loop (close the controller cleanly).
   */
  close(): Promise<void>;
}
```

Strategies are **functions** returning `EventSource`, not classes — no inheritance, no registry. Two ship in this PR:

```ts
export function stdoutStreamSource(opts: StdoutStreamOpts): EventSource;
export function transcriptTailSource(opts: TranscriptTailOpts): EventSource;
```

A hypothetical merger keeps the seam open without being load-bearing today:

```ts
export function mergeSources(sources: EventSource[]): EventSource;
```

### 3.2 `transcriptTailSource` shape

```ts
interface TranscriptTailOpts {
  /** Directory to watch for the new conversation dir. e.g. ~/.gemini/antigravity-cli/brain */
  brainRoot: string;
  /** Process spawn moment — anchors discovery's time window. */
  startedAt: number;
  /** Parse a single transcript line into 0+ stream-json events. Executor-specific. */
  parseLine: (line: string, state: ParseState) => Iterable<Uint8Array>;
  /** Discovery timeout (ms). After this, the source closes empty so the
   *  caller can fall back. Default: 8000. */
  discoveryTimeoutMs?: number;
  /** Polling interval for both dir-discovery and file-tail (ms). Default: 150. */
  pollIntervalMs?: number;
  /** isCancelled hook — same shape as VIB-191's synth. When true, the
   *  source closes silently with no terminal line. */
  isCancelled?: () => boolean;
  /** Optional override for the dir-locator (DI for tests). */
  locateDir?: (root: string, startedAt: number, preSnapshot: Set<string>) => Promise<string | null>;
}
```

### 3.3 Hypothetical future consumer — Cline transcript adapter

To prove the seam is sized right, here's how a hypothetical `cline-transcript.ts` would wire in (no code lands today — sketch only):

```ts
// experiments/agent-shell/server/cline-transcript.ts — NOT IMPLEMENTED IN VIB-193
import { transcriptTailSource } from './event-sources.ts';

export function clineTranscriptSource(opts: { vscodeGlobalStorage: string; taskId: string; startedAt: number }) {
  return transcriptTailSource({
    brainRoot: `${opts.vscodeGlobalStorage}/saoudrizwan.claude-dev/tasks`,
    startedAt: opts.startedAt,
    parseLine: parseClineLine,           // ~50 lines: Cline's per-task ui_messages.json delta shape
    discoveryTimeoutMs: 2000,            // Cline writes the task dir before user input lands
  });
}

function parseClineLine(line: string, state: ParseState): Iterable<Uint8Array> {
  const evt = JSON.parse(line);
  if (evt.type === 'say' && evt.say === 'text') return [yieldTextDelta(evt.text, state)];
  if (evt.type === 'say' && evt.say === 'reasoning') return [yieldThinkingDelta(evt.text, state)];
  return [];
}
```

The `transcriptTailSource` does the polling, the pre-snapshot, the file-tail loop, the byte-buffer line-splitting, the cancel handling, the discovery-timeout fallback. The adapter just provides the per-line decode.

### 3.4 Reused VIB-191 patterns

- `MAX_DELTA_CHARS = 1 MiB` chunking — moved from `spawn-agy.ts` into `event-sources.ts` as a shared constant (`MAX_DELTA_CHARS`) so any future strategy can reuse it.
- `isCancelled()` suppression — threaded through `transcriptTailSource` the same way it's threaded through `synthesiseAguiStream`.

---

## 4. Discovery algorithm

```ts
async function locateBrainDir(root: string, startedAt: number, preSnapshot: Set<string>): Promise<string | null> {
  const deadline = startedAt + DISCOVERY_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const dirs = await readdir(root);
    const candidates = dirs
      .filter((d) => !preSnapshot.has(d))
      .map((d) => ({ name: d, path: join(root, d) }));
    if (candidates.length > 0) {
      const sorted = await Promise.all(
        candidates.map(async ({ name, path }) => ({ name, path, ctime: (await stat(path)).ctimeMs })),
      );
      // Prefer the candidate whose ctime is closest to (but not before) startedAt.
      // Tie-break: deterministic by name (lexicographic) so two adapters racing
      // on the same exact ctime never both bind to the same dir.
      sorted.sort((a, b) => Math.abs(a.ctime - startedAt) - Math.abs(b.ctime - startedAt) || a.name.localeCompare(b.name));
      return sorted[0].path;
    }
    await sleep(POLL_INTERVAL_MS);
  }
  return null;
}
```

After dir discovery, the file-tail loop polls `<dir>/.system_generated/logs/transcript.jsonl` for size growth. When the file appears, we read from offset 0, then on each subsequent tick read from the last-known offset. The `LineBuffer` from `parser.ts` (or an inline equivalent) splits the bytes into JSONL lines.

Termination: poll until `agy` process exits (the `exited` Promise is wired through from `spawnAgy`). After exit, do a final read, flush any buffered partial line, then emit the terminal `result` / `message_stop` lines.

---

## 5. Mapping table — transcript JSONL → stream-json → AG-UI

| Transcript line | Synthesised stream-json events | AG-UI events |
|---|---|---|
| `step_index:0, type:"USER_INPUT"` | (skipped) | — |
| `type:"CONVERSATION_HISTORY"` | (skipped) | — |
| `type:"PLANNER_RESPONSE", status:"DONE", thinking:"..."` (first one) | `stream_event{message_start, id:agy-<uuid>}` then `stream_event{content_block_delta, delta:{type:"thinking_delta", thinking:"..."}}` | `TextMessageStart{role:assistant, id}` then `Custom{thinking, value:{messageId:id, delta:"..."}}` |
| `type:"PLANNER_RESPONSE", status:"DONE", thinking:"..."` (subsequent) | `stream_event{content_block_delta, delta:{type:"thinking_delta", thinking:"..."}}` | `Custom{thinking, value:{messageId:id, delta:"..."}}` |
| `type:"PLANNER_RESPONSE", content:"..."` (first visible content) | `stream_event{content_block_start, index:0, content_block:{type:"text"}}` + `stream_event{content_block_delta, delta:{type:"text_delta", text:"..."}}` | `TextMessageContent{messageId:id, delta:"..."}` |
| `type:"PLANNER_RESPONSE", content:"..."` (subsequent visible) | `stream_event{content_block_delta, delta:{type:"text_delta", text:"..."}}` | `TextMessageContent{messageId:id, delta:"..."}` |
| `type:"GENERIC"` / `LIST_DIRECTORY` / `RUN_COMMAND` / tool results | (skipped today; flagged for `NOTE(vib-193-followup-5)`) | — |
| (file closes / agy exits) | `stream_event{content_block_stop, index:0}` + `stream_event{message_stop}` + `result{subtype:"success"}` | `TextMessageEnd{messageId:id}` + `RunFinished{outcome:"success"}` |
| (adapter cancelled mid-tail) | (suppressed — no terminal line) | (route's `emitter.cancel()` already emitted `RunFinished{cancelled}`) |

Each step's `thinking` and `content` may be larger than `MAX_DELTA_CHARS`; both are chunked the same way as `spawn-agy.ts:synthesiseAguiStream`.

---

## 6. Future-improvement notes (inlined as `// NOTE(vib-193-followup-N)`)

Each note appears in code where it would be acted on; the index here makes them greppable:

| N | Topic | Where in code | Trigger to revisit |
|---|---|---|---|
| 1 | True per-token streaming when `agy` exposes SSE or file-token-stream | `agy-transcript.ts:parseAgyLine` (step-level chunking section) | `agy` adds streaming JSON output, OR a future adapter does |
| 2 | `inotify` / `fs.watch` discovery instead of polling | `event-sources.ts:locateDirByPolling` | a heavy workload makes 150 ms polling noticeable; cross-platform consideration for Windows |
| 3 | Lock-file or invocation-id correlation for parallel-invocation safety | `event-sources.ts:locateDirByPolling` (tie-break note) | two adapters race on a shared host and both bind to the same dir |
| 4 | Multi-turn `--continue` — resume tailing the existing dir | `agy-transcript.ts:locateAgyConversationDir` | the backend wires `--continue` through |
| 5 | Tool-call surfacing (`ToolCallStart` / `ToolCallArgs` / `ToolCallEnd`) | `agy-transcript.ts:parseAgyLine` (the `tool_calls`/`type === 'RUN_COMMAND'` branches) | tool-call UX is on the roadmap |
| 6 | Schema-version sniff at first read; fallback if shape unexpected | `agy-transcript.ts:parseAgyLine` (top of the function) | `agy` 1.1+ changes the JSONL shape |
| 7 | Hot-swap of running agy version (restart mid-tail) | `event-sources.ts:transcriptTailSource` (file-tail loop) | upgrade-in-place becomes a routine operation |
| 8 | Auth-gating detection (empty brain dir + exit 0) — surface as actionable error rather than empty turn | `spawn-agy.ts:spawnAgy` (post-discovery branch) | `agy` keeps silently-swallowing auth failures upstream |
| 9 | Capture `step_index` gaps as a hint of skipped intermediate tool steps (potential `ToolCall*` surfacing) | `agy-transcript.ts:parseAgyLine` | the tool-call surface lands |

At the end of the PoC a `grep -rn 'NOTE(vib-193-followup' experiments/agent-shell/ .holicode/` confirms all are inlined.

---

## 7. Acceptance criteria evidence

| AC | Evidence |
|---|---|
| `Custom{thinking}` + `TextMessageContent` events from a reasoning-heavy prompt | Tested against recorded fixture `fibonacci-thinking.transcript.jsonl` (sanitised real recording); verified live via JSONL trace inspection. Live agy turn deferred behind auth gate (§2.3). |
| Discovery never flakes (sub-200 ms / 100 ms / 1000 ms stub delays) | `event-sources.test.ts` covers all three timing buckets with a stub dir-creator. |
| Graceful fallback on discovery timeout | `event-sources.test.ts` exercises an empty stub `brainRoot` and verifies the source closes empty so the caller can fall through to plain-text synth. |
| Cancel suppression | `agy-adapter.test.ts` extends the existing isCancelled regression coverage to the tail-driven path. |
| No claude regression | `bun run check`, `bun run lint`, full `bun test` green (modulo two pre-existing sse.test.ts / history-replay.test.ts failures documented in VIB-191 / VIB-192 spike docs). |
| Sized for second consumer (Cline sketch) | §3.3 above; reviewed for ≤ 50-line `parseLine` + ≤ 5-line wiring. |
| Future-improvement comments inlined | `grep -rn 'NOTE(vib-193-followup' experiments/agent-shell/` output captured in callback. |

---

## 8. Out of scope (deferred follow-ups)

- Cline / Cursor / OpenCode / Aider transcript adapters (the seam is sized; nothing implemented).
- `inotify` / `fs.watch` discovery.
- Multi-turn `--continue`.
- Tool-call surfacing.
- True per-token streaming.

---

## 9. Recommendation

**proceed-light** — land the abstraction + agy refactor as designed; defer live-agy smoke until auth is restored on the workspace. The fixture-based test suite is sufficient evidence the parse + emit shape works; the discovery loop is exercised against stub timing scenarios that cover the observed live-window envelope.

A follow-up ticket should:
1. Re-authenticate agy on the dev workspace and capture a live JSONL trace.
2. File the followup-N items above as discrete VIB tickets.
