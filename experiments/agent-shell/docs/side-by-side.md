# Side-by-side: agent-shell vs Vibe Kanban (v0.1 walkthrough)

| Field | Value |
|---|---|
| Epic | [VIB-98](../../.holicode/specs/agent-shell/) |
| Closes | T8 (VIB-106) |
| Audience | The user reviewing whether agent-shell v0.1 is "useful enough" before approving the merge of `feature/agent-shell-poc` into `main` |
| Spec source | [`.holicode/specs/agent-shell/`](../../.holicode/specs/agent-shell/) |

## Goal

Prove that **agent-shell can serve the same Claude Code session that
Vibe Kanban can** — same prompt, same model, same `cwd` — and capture
a candid value-density comparison. The output is twofold:

1. The filled-in **assessment grid** below (subjective parity rating
   per criterion).
2. The recorded **implementation-size figures** to anchor the "is the
   feature/quality delta worth the LOC delta?" conversation.

LOC is a **comparison metric, not a quality gate**
([TD §11](../../.holicode/specs/agent-shell/02-technical-design.md#11-verification-plan)).
If agent-shell is bigger than the comparable VK subset, that's a
finding to investigate — not a build failure.

## When to run it

Once T1–T8 are landed on `feature/agent-shell-poc`, before approving
the v0.1 merge to `main`. ~20 minutes end-to-end.

## Setup

You need two HTTP servers running with **the same** `CLAUDE_BIN`,
model, and working directory.

### Vibe Kanban

```bash
cd <repo-root>
pnpm i              # if first run
pnpm run dev        # serves the web app + backend; default frontend port 3000 (5173 if overridden)
```

Note your VK frontend URL; the default is reported in the dev log.
Pick a project that points at the same `<cwd>` you'll feed
agent-shell.

### agent-shell

```bash
cd experiments/agent-shell
bun install                                  # if first run
export CLAUDE_BIN=$(which claude)
export CLAUDE_MODEL=<same model VK uses>     # optional; omit to take the CLI default
export CLAUDE_EFFORT=high                    # optional; recommended for thinking visibility
export VITE_AGENT_SHELL_CWD=<absolute path same as VK project cwd>
bun run dev
```

> **Tip — thinking visibility (VIB-114)**: set `CLAUDE_EFFORT=high` (or
> `max`) before `bun run dev` to ensure `thinking` content blocks are
> streamed during the comparison. Default effort skips thinking on
> trivial prompts, which can make the streaming-thinking UX look like
> it's missing when in fact the model just didn't emit any. Mirror the
> same effort level in VK if you want the comparison to be apples-to-
> apples.

Open <http://localhost:5180>.

> **Coder / remote workspaces**: if the browser is not on the same machine
> as the dev server (e.g. running inside a Coder workspace and accessed
> via Coder's URL mapping), start dev with
> `AGENT_SHELL_HOST=0.0.0.0 bun run dev` so both Bun and Vite bind on all
> interfaces and Vite accepts the proxied hostname.

> **Multi-worktree dev (Playwright + sibling agents)**: if you also run
> Playwright (`bun run test:e2e`) on a host that has another agent's
> worktree active, set `AGENT_SHELL_E2E_PORT_OFFSET=500` in your shell so
> the test ports don't collide with the sibling's `bun run dev`. Defaults
> are fine for single-worktree dev. See `experiments/agent-shell/CLAUDE.md`
> § Multi-worktree port hijacking for the full recipe.

`VITE_AGENT_SHELL_CWD` is one of three ways to provide the cwd; the page
also honors `?cwd=<absolute>` in the URL and an in-banner input that
persists to `localStorage` on first submit. See README §Choosing a
working directory for the full resolution order. For this walkthrough
either path is fine — pick whichever matches how you start the dev
server.

#### Optional pre-flight: real-Claude smoke

Before running the walkthrough, you can ask agent-shell to verify
end-to-end that a real Claude turn round-trips through the UI:

```bash
bun run test:e2e:real
# then open: experiments/agent-shell/playwright-report/index.html
```

The smoke spec drives a single short prompt, asserts the user bubble
lands, the assistant text streams in, and the run terminates — and
attaches the captured `.sessions/<id>.jsonl` to the HTML report so you
can scrub through the AG-UI tape without re-driving the demo. See
README §Smoke testing against real Claude for the full requirements
(authenticated `claude` CLI on PATH; not-rate-limited account). It's
optional for the walkthrough but a fast confidence check before
spending 20 minutes on the side-by-side itself.

## Procedure

1. Pick a representative prompt that exercises text + tools +
   thinking. Suggested:

   > "Summarize the README at the root of this repo and list the three
   > most important sections."

2. Send it in **VK** first. Watch:
   - Streaming smoothness (do tokens land smoothly or in big lumps?).
   - Whether the thinking block is visible / collapsed nicely.
   - How tool calls (Read, Glob, Grep) are presented.
   - Cancel-button responsiveness if you hit cancel mid-turn.
   - The dev-loop: edit a Chat component, save, observe reload time.

3. Send the **same prompt** in agent-shell at <http://localhost:5180>.
   Repeat the same observations.

4. Repeat for one cancellation case: send the prompt in both shells,
   wait for the first text delta to render, click Cancel, observe how
   the bubble settles (does it say "interrupted"? does the input
   re-enable promptly?).

5. Optionally repeat for one error case: kill the `claude` CLI mid-turn
   (e.g., `pkill claude`) and observe how each shell surfaces it.

6. After both walkthroughs, run the LOC report (see
   [Implementation size](#implementation-size) below) and fill in the
   bottom row of the grid.

## Assessment grid

Fill `★ / ☆ / —` (better / worse / parity) per criterion, then add a
short note. Be candid.

| Criterion | VK | agent-shell | Notes |
|---|---|---|---|
| Streaming smoothness (token-level) |  |  |  |
| Thinking display (collapse / running indicator) |  |  |  |
| Tool-card legibility (args + result) |  |  |  |
| Cancel responsiveness (UI + backend) |  |  |  |
| Error surface (mid-turn CLI crash) |  |  |  |
| Dev-loop edit-to-reload (component change) |  |  |  |
| Overall: "useful enough?" subjective rating |  |  |  |
| Implementation size — TS+TSX SLOC | _from `cloc` of VK subset_ | _from `bun run report:loc`_ | see [Implementation size](#implementation-size) |

## Implementation size

> **Posture**: report and reason about it; don't fail the build on it.
>
> *"I wouldn't be too obsessed about LOC. The line-of-code constraint
> was for comparison with the reference implementation. Even if it
> ends up larger, we can compare and see whether it's of any value or
> anything that can be optimized. Don't obsessively minimize at the
> cost of code quality or feature quality."* — user, 2026-05-09

### agent-shell figure

```
$ bun run report:loc
```

Reported on the v0.1 branch (T1–T8 + VIB-107 + VIB-111 merged into
`feature/agent-shell-poc`):

| Dir | Files | SLOC (TS+TSX) |
|---|---:|---:|
| server/ | 9 | 1320 |
| web/ | 9 | 934 |
| shared/ | 1 | 72 |
| test/ | 11 | 1803 |
| **total** | **30** | **4129** |

Production-only subtotal (excluding `test/`): **2326 SLOC** across
server + web + shared.

The `loc-measure.ts` counter approximates `cloc`'s default for
TypeScript: blank lines and comment-only lines are skipped, block
comments are stripped. It excludes `node_modules/`, `dist/`,
`.sessions/`, `test/fixtures/`, and the script itself.

### Comparable VK subset

The "same job" inside VK is split across three layers — record the
SLOC for each so the comparison stays honest:

1. **Frontend chat surface**
   `packages/web-core/src/features/workspace-chat/**`
   (~29 .ts/.tsx files at the time of T8): the workspace's chat panel
   container, store wiring, and the message-rendering pipeline that
   converts normalized log entries to React.

2. **Chat presentation primitives**
   `packages/ui/src/components/Chat*.tsx` (~19 files): the visual
   leaves — `ChatAssistantMessage`, `ChatThinkingMessage`,
   `ChatToolSummary`, `ChatMarkdown`, etc.

3. **Backend streaming pipeline (Rust)**
   `crates/executors/src/executors/claude/` + the relevant slices of
   `crates/executors/src/logs/` (the normalized-entry / "patch"
   pipeline that produces the events the frontend renders).

Suggested commands to reproduce:

```bash
# TypeScript + TSX slice (count without cloc, mirrors loc-measure):
find packages/web-core/src/features/workspace-chat \
     packages/ui/src/components \
  -type f \( -name '*.ts' -o -name '*.tsx' \) \
  ! -name '*.d.ts' \
  -exec wc -l {} + \
  | tail -n 1                       # crude; cloc preferred when available

# If cloc is installed:
cloc --include-lang=TypeScript,TSX \
  packages/web-core/src/features/workspace-chat \
  $(ls packages/ui/src/components/Chat*.{ts,tsx} 2>/dev/null)

# Rust slice:
cloc --include-lang=Rust \
  crates/executors/src/executors/claude \
  crates/executors/src/logs
```

The `cloc` figure is the right comparison; `wc -l` is a fallback that
overcounts (counts blank + comment lines).

Fill in the three rows below after running:

| VK slice | Lang | Files | SLOC |
|---|---|---:|---:|
| `packages/web-core/src/features/workspace-chat` | TS+TSX |  |  |
| `packages/ui/src/components/Chat*` | TS+TSX |  |  |
| `crates/executors/src/executors/claude` + `logs/` | Rust |  |  |
| **VK total (chat surface)** | mixed |  |  |

Then put the agent-shell `total` (4009) and the VK total side by side
in the grid's last row, and reason about value density:

- Does agent-shell deliver more or fewer features for its LOC?
- Where is agent-shell *deliberately* smaller (no diff renderer, no
  approval cards, no worktrees, no SQLite)?
- Where is agent-shell *unintentionally* bigger? (Tests are ~45% of
  agent-shell's total — a deliberate investment in reducer + parser
  unit coverage that VK pushes to integration tests; worth recording
  as a finding rather than treating as overhead.)

## What agent-shell deliberately doesn't have (yet)

These are scoped out of v0.1 by design — see TD §10 and the
[TD-FOLLOWUP list](../../.holicode/specs/agent-shell/02-technical-design.md#10-td-followups-deferred-work-not-v01)
— so a parity gap on any of them is **expected**:

- Multi-CLI adapters (Codex, Gemini, OpenCode) — TD-FOLLOWUP-6.
- HITL approval cards (`useInterrupt` UI, `RunFinished{interrupt}`) —
  TD-FOLLOWUP-7.
- Edit-and-rerun, branching, fork — TD-FOLLOWUP-2.
- Multi-session UI (sidebar list) — TD-FOLLOWUP-4.
- Worktree management — TD-FOLLOWUP-9.
- SQLite session store / cross-restart resume — TD-FOLLOWUP-8.
- Tool-call detail pane — TD-FOLLOWUP-10.
- Long-running `claude` subprocess (per-turn spawn instead) —
  TD-FOLLOWUP-1.
- Diff renderer for `Edit` / `Write` tool results — VK has it; v0.1 of
  agent-shell renders the raw `tool_result` content.
- Auth / TLS / non-localhost transport.

## What agent-shell has that's interesting

Worth calling out because they're the **value density** wins, even
though they don't show up in the LOC delta directly:

- **`useExternalStoreRuntime`'s `cancelRun()` is just `onCancel +
  queue-clear`** under the hood (verified in
  `node_modules/@assistant-ui/react/dist/client/ExternalThread.js`
  during VIB-104). agent-shell got cancel UX for free; VK owns a
  custom adapter for the same surface.
- **AG-UI as the wire format** — a single event vocabulary covers
  text, thinking, tool calls, and run lifecycle. VK's pipeline serves
  JSON Patch over a normalized log; both work, but AG-UI keeps the
  client reducer ~40% smaller because the events already encode the
  intent ("a tool started", not "a log row was inserted at index N").
- **Single Bun process** for HTTP + SSE + child-process management —
  one binary to run, no Cargo workspace. The trade-off: no Rust
  performance ceiling and no SQLite migrations, but for a single-user
  PoC that's not a real cost.
- **Empty `TextMessage` envelopes are valid** (TD §6.3 Rule C). A
  tool-only or thinking-only assistant message still gets a bracketing
  Start/End pair so the reducer never has to lazy-create parents from
  `parentMessageId`.

## v0.2 candidates surfaced during T1–T8

Captured here so they don't get lost when the user runs the
walkthrough:

- **VIB-109** (filed during T8): in-flight POST guard in
  `useAgentShellRuntime.ts` to eliminate the StrictMode-induced 409
  console noise (one-line fix; reviewer flagged during VIB-105). Low
  priority; doesn't block the v0.1 walkthrough.
- **VIB-108** (already filed): backend session-replay completeness —
  low priority; the channel currently replays the last assistant
  message correctly but skips earlier history. Not blocking the
  walkthrough.
- **TD-FOLLOWUPs 1–11** (TD §10) — each gets its own VK issue when
  v0.2 planning starts.

## Done when…

- The grid is filled with `★ / ☆ / —` ratings + notes.
- The three VK SLOC rows are filled (or the user explicitly opts to
  skip the LOC comparison and only judge UX parity).
- The user can answer "useful enough?" with a confident yes / no /
  yes-with-caveats.

The runbook itself is appendable: jot follow-up findings inline as
you go. The conversation that lands the v0.2 plan starts here.
