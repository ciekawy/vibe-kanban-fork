# C1 — In-chat widgets BASIC

> Group C deliverable for VIB-146 (parent VIB-143). Companion to C2 (advanced widgets) and C3 (concurrent + A2A multiplex). Foundational research for the agent-shell PoC.

## Scope

Inline widgets for the most common agent → user interactions in a chat shell:

- **User-question dialogs** (single-select, multi-select, free-text fallback) — agent asks a structured question, user answers, agent resumes.
- **Onboarding widgets** (CWD picker, executor picker, model picker, first-time config flow) rendered inline in the transcript.
- **Opaque setup dashboards** — embedded interactive auth/setup flow whose internal state (credentials, secrets, paths) is *not* leaked into the chat history. Reference pattern: Obsidian community plugins that capture iCloud / API credentials inside an isolated dashboard view.

Out of scope here (covered elsewhere):

- Charts / calculators / mini-apps → C2.
- Mid-turn input incorporation, queueing, multi-source A2A delivery → C3.
- Approval card for tool-permission gates is implementation-shared with question dialogs but is treated under VIB-142's plan-approval card (already specced).

## TL;DR for agent-shell v0.1 PoC

| Widget | Scope | Wire model | Renderer | v0.1 verdict |
|---|---|---|---|---|
| Single/multi-select question | M (MCP-bound) | **MCP `elicitation/create`** request | inline form card | **Recommended** |
| Free-text question fallback | M | MCP elicitation `string` schema | inline input card | **Recommended** |
| CWD / executor / model picker | **H (host-local)** | host "ask" envelope borrowing elicitation schema shape | inline picker card | **Recommended** |
| Confirmation / approval | M or H | elicitation `boolean` OR plan-approval card (VIB-142) | inline buttons | **Recommended** (reuse VIB-142 card) |
| Opaque setup dashboard (creds, OAuth) | H | host-local; protocol-level analog is MCP elicitation **URL mode** | popout panel, returns status only | **Defer to v0.2+** (security hardening required) |

**Architectural verdict**: ground the basic-widget *envelope* on the **MCP `elicitation/create` schema shape** (Anthropic spec v2025-11-25), but use it in two scopes (see §1.1 and §4): **scope M** = literal MCP requests when an MCP server is in the loop; **scope H** = host-local "ask" envelopes for startup/onboarding (where MCP's request-association rule doesn't apply). Both render identically via **assistant-ui `MessagePartPrimitive.Data`** (per chat-rendering-layer-spike). Use **Vercel AI Elements `Confirmation`** as the visual style donor. Treat AionUi permission cards and Claude Code TUI pickers as inspiration, not protocol.

---

## 1. Standardized protocols for "agent asks user a structured question"

### 1.1 MCP `elicitation/create` — primary recommendation

The Model Context Protocol's elicitation feature (spec v2025-11-25) standardizes server→client requests for structured user input. It is the only spec-grade, framework-neutral protocol for the basic-widget category.

**Two modes**:

- **Form mode** (default) — inline structured data collection with JSON Schema validation. The user-entered data passes through the MCP client.
- **URL mode** (new in v2025-11-25) — out-of-band sensitive interactions (auth, payments). Credential data **never** transits through the chat client. This is the protocol-level analog of the "Obsidian dashboard" pattern (see §3).

**Wire format (form mode)**:

```json
{
  "method": "elicitation/create",
  "params": {
    "mode": "form",
    "message": "Pick the working directory for this session",
    "requestedSchema": {
      "type": "object",
      "properties": {
        "cwd": {
          "type": "string",
          "enum": ["/home/me/project-a", "/home/me/project-b"]
        }
      },
      "required": ["cwd"]
    }
  }
}
```

**Response actions** (three-value enum): `accept` + `content`, `decline`, `cancel`. The three-value response is important for UX — distinguishing "no" from "I don't want to answer" feeds back to the agent's downstream logic.

**Schema constraints**: flat objects with primitive types (`string` with `email`/`uri`/`date-time` formats, `number`/`integer`, `boolean`, `enum`). No nested objects, no conditional logic. This is fine for v0.1 — most agent-question UX boils down to "pick one of N", "pick many", or "type free text". For richer interactions, escalate to URL mode (or a custom artifact, but artifacts are C2 territory).

**Limitation**: form mode forbids passwords / API keys / tokens. Anything secret-bearing must go via URL mode.

**Adoption (May 2026)**: production implementations exist at WorkOS, IBM, Cisco. The spec is the closest thing to a portable standard for this widget class.

**Important constraint — request association**: an MCP `elicitation/create` is issued *by an MCP server in response to an active client tool call*; it is not a general "server pushes a question to the user" primitive. The MCP client only honors elicitation requests that arrive while a request from the user side is in flight. Practical consequence: literal MCP elicitation only fits **agent-shell tool interactions backed by an MCP server**. For **host-local startup onboarding** (CWD pick at first launch, executor pick before any agent runs, model pick from a settings panel), there is no in-flight MCP request to associate the elicitation with — so those cases use the *shape* of the elicitation schema as a host-local widget protocol, not the wire-level `elicitation/create` request itself. The two scopes are summarised in §4 below.

### 1.2 AG-UI / CopilotKit `useInterrupt`

AG-UI's interrupt event is a generalized "pause + resume" primitive at the run-stream level. The current shape (per `docs.ag-ui.com/drafts/interrupts`, May 2026) is approximately:

- `RunFinished` carries `outcome.type = "interrupt"` plus an `interrupt` object.
- The `interrupt` object includes an `interruptId`, a `reason` (vocabulary continues to evolve — current values include things like `tool_call`, `input_required`, plus the older `human_approval | upload_required | policy_hold | custom` family), and an optional **`responseSchema`** (JSON Schema describing what the resume payload must look like).
- Resume is a new run input that echoes `interruptId` and supplies a `resume` array (or single payload) honoring `responseSchema` when present.

**Strength**: framework-agnostic, transport-native HITL. Multi-purpose (forms, file uploads, policy holds, tool-call gates) in one event shape. With `responseSchema`, the client-side renderer can validate the user's response against a contract — narrowing the historical "untyped payload" gap.

**Comparison to MCP elicitation**: not "untyped vs typed"; both can carry a JSON Schema for the response. The real distinction is *scope*:

- **MCP elicitation** is a dedicated **MCP-client feature** — fits when the agent-shell already speaks MCP to a server and the server wants structured user input mid-tool-call. Strict spec-grade schema vocabulary (flat primitives + enum + format), strict three-value response (`accept` / `decline` / `cancel`), strict request-association.
- **AG-UI interrupt** is **transport-native HITL on the agent run stream** — fits when the agent-shell already speaks AG-UI to its agents and wants any pause-resume use case (not just questions). More flexible payload, looser schema discipline (optional `responseSchema`), no request-association requirement.

**Verdict**: pick by transport. If the agent-shell adopts AG-UI events end-to-end (Path A in `area-d-session-chat.md`), AG-UI interrupts are the natural HITL primitive. If the agent-shell speaks MCP for tool servers, elicitation is the natural primitive for tool-bound questions. The two are not mutually exclusive — they sit at different layers and may coexist.

> Currency caveat: AG-UI's interrupt section is in active draft at the time of writing; readers should consult `docs.ag-ui.com/drafts/interrupts` for the canonical reason vocabulary and resume semantics, since exact field names are still evolving.

### 1.3 OpenAI Agents SDK tool-calling + `needsApproval`

OpenAI's `needsApproval: true` flag pauses a run with `result.state.approvals[]`, resumed via `state.approve()` / `state.reject()`. Coarse-grained (yes/no); multi-field forms require a custom wrapper around tool input/output.

**Verdict**: not a question protocol per se — it's an approval gate. Useful as a model for the **plan-approval / tool-approval** card (already covered in VIB-142). Don't conflate with general structured-question elicitation.

### 1.4 Claude artifacts as ad-hoc question/dialog containers

Claude artifacts (HTML/React in a sandboxed iframe) can render an arbitrary form. Stateless across sessions, no `localStorage`, no DOM access to parent. Suited for *rich* one-off interactions — not for spec-grade structured Q&A.

**Verdict**: pattern donor for C2 (advanced widgets), not C1. For "pick one of three" questions, an artifact is overkill.

---

## 2. UI patterns from reference projects

### 2.1 Vercel AI SDK Elements — `Confirmation` (visual donor)

AI Elements (`elements.ai-sdk.dev`) ships a `Confirmation` component built on shadcn/ui — accept/reject states, request payload preview, integration with `useChat`. Streams tool-call objects with structured approval metadata; the component handles state transitions.

**There is no pre-built `Question` / `Choice` / `Form` component**, but `Confirmation` plus the message-stream / tool-call pattern is the right *shape* for inline widgets. Adopt the styling, build `Question`/`Choice` ourselves on the same primitives.

### 2.2 assistant-ui — `MessagePartPrimitive.Data` (recommended renderer)

Generative UI: agent emits a `data` message-part — e.g. `{ type: "data", name: "question", data: { text: "Proceed?", options: ["yes", "no"] } }` — and the client maps `name → React component` via `makeAssistantDataUI()` / inline renderer. Position-faithful: the widget is rendered inline at the exact transcript position the agent emitted it.

**Two HITL paths in assistant-ui**:

1. **Interrupt state**: `useLangGraphInterruptState()` exposes the interrupt payload directly — render whatever React UI captures the response, call `resume(payload)` to send the answer back.
2. **Tool-call args interception**: parse the streaming `argsText` JSON, render a custom UI inside `ToolCallPrimitive`, intercept submit before the tool is dispatched.

The **Data part + interrupt** combination is the clearest mapping for an MCP-elicitation-driven widget: the elicitation request is a Data part keyed by elicitation `id`; the user's submission resolves the elicitation pause via interrupt-style resume.

**Verdict**: directly applicable; this is the recommended composition with MCP elicitation.

### 2.3 AionUi PermissionDialog / ApprovalCard

AionUi (Electron + Vite + React + ACP/JSON-RPC over stdio) renders permission cards as modal dialogs with sidebar pending-approval badges, plus YOLO/Full-Auto bypass modes. Tightly coupled to ACP's task-delegation model (leader → teammates).

**Verdict**: inspiration for the visual affordance (sidebar-badge for pending approvals) and bypass-mode UX. Don't import the protocol — ACP is too heavy for a single-agent v0.1 shell.

### 2.4 deep-chat custom buttons

deep-chat's `customButtons` are property-driven, not stream-driven. The agent has no native "emit a button into the message" API; you bolt buttons onto the input area or inject HTML via plugin.

**Verdict**: skip. Wrong directionality.

### 2.5 Claude Code TUI pickers

`/model`, executor profile picker (in Claude Squad), `claude --model <alias>` — Ink-based React-in-terminal selection menus. Pre-chat / mid-session command, not chat-embedded.

**Verdict**: inspiration for keyboard interaction (arrow nav, enter-to-confirm, escape-to-cancel), not for the protocol or rendering location. Worth borrowing for the agent-shell terminal-equivalent client (if/when one exists). For a web client, irrelevant.

---

## 3. The Obsidian-dashboard pattern (opaque setup widgets)

The user has personal experience with an Obsidian community plugin pattern wherein an interactive dashboard (e.g. iCloud sync / `pyicloud`-style auth) is rendered inside the note-taking app while the captured credentials remain **opaque to the underlying note / chat history**. Generalizing for an agent-shell:

> A widget that captures sensitive setup state (auth tokens, API keys, file paths, working-dir picks) without echoing that state into the persistent transcript, and returns only a status signal ("config completed for X") to the chat.

### 3.1 Mechanism in Obsidian

Two primary Obsidian patterns implement this:

1. **Plugin Settings Tab** — every plugin has an isolated Settings panel. The actual `obsidian-icloud` plugin (`mnott/Obsidian-iCloud`) takes the simplest path: it doesn't capture credentials at all — it relies on the OS-level iCloud authentication already configured in the system. **The best isolation is no capture.**
2. **Custom view / modal form** — for plugins that *do* capture secrets (`obsidian-secure-store`, `obsidian-encrypt`), the credential is captured in a modal form, encrypted (AES-256-GCM with PBKDF2, 100K iterations), and stored in `.obsidian/plugins/<id>/data.json` (per-vault) or in the OS keychain (Obsidian v1.11.0+ SecretStorage API). It never enters the synced vault content.

### 3.2 Translation to chat shell

```
Chat transcript (immutable log)
└── Contains: "Assistant configured X (status: ✓)"

Widget state store (opaque to transcript)
└── Contains: encrypted credentials, file paths, setup completion flags
    ├── OS keychain (recommended)
    └── Encrypted file (AES-256-GCM) (fallback)

Widget render layer (popout / side-pane / inline iframe)
└── Captures sensitive values
└── Persists to widget state store
└── Returns to transcript only a status sentinel
```

**Key isolation principle**: the widget captures, encrypts, persists *out-of-band*. The chat transcript records only that configuration occurred. This is the **MCP elicitation URL mode** pattern at the protocol layer — the spec already anticipates this.

### 3.3 VS Code analogues (cross-reference)

- **VS Code webview API** — sandboxed extension webviews, message-passing only, no direct DOM access.
- **VS Code AuthenticationProvider** — `vscode.authentication.getSession()`; tokens land in SecretStorage (Keychain/Credential Manager/libsecret), never embedded in URLs or transcript.
- **VS Code Walkthroughs** — multi-step onboarding flows (e.g. Qwen Code captures API key + region via QuickPick + InputBox); only completion status is recorded.

The web equivalent for an agent-shell is an iframe with `postMessage` + a server-side secret store keyed by session id.

### 3.4 Security gotchas

- **Audit-log gap**: with widget state out-of-band, auditors can see *that* configuration occurred but not *what* values were set. Mitigation: a separate, encrypted, tamper-evident config-event log, distinct from the chat history.
- **Replay risk**: if the user re-runs an old transcript, a cached widget state may silently apply. Mitigation: widget should validate freshness + version + expiry; require explicit re-auth for sensitive operations.
- **Encryption-at-rest only**: OS keychains protect at rest, not always in process memory. Mitigation: TLS for any widget↔backend leg; avoid file-based storage for short-lived secrets.
- **UX confusion**: users expect everything "in the chat" to *be* in the chat. Mitigation: explicit visual affordance ("This configuration is private to this session — not stored in transcript") and explicit status messages.
- **Session-export surprise**: exporting the chat to MD/PDF will *not* include widget state — desirable for security, but users should be told.

### 3.5 Verdict for v0.1 PoC

- **Elicitation-shaped basic widgets** → **v0.1 ready** for non-secret inputs. Per the M/H split in §1.1 and §4:
  - **Scope M** (literal MCP `elicitation/create`, form mode): free-text questions, single-/multi-select questions, yes/no confirmations emitted by an MCP server during a tool call.
  - **Scope H** (host-local "ask" envelope borrowing the same schema shape): CWD pick, executor pick, model pick, and any other host-side onboarding/configuration step where there is no in-flight MCP request to associate with.
- **Opaque setup dashboard (creds, OAuth)** → **Defer to v0.2+**. The protocol-level analog is MCP elicitation **URL mode**, but the broader security surface (encryption-at-rest, key management, audit log, replay protection) is non-trivial and out of scope for a "render conversation in chat UI" v0.1 PoC. For v0.1, the working assumption is that any sensitive setup happens *outside* the agent-shell (e.g. at CLI launch via env vars), and the chat-rendered widgets are non-secret only.

---

## 4. Recommended widget catalog for agent-shell v0.1

The catalog splits into **two scopes** because of the MCP elicitation request-association constraint (§1.1):

- **Scope M (MCP-bound)** — widgets emitted by an MCP-server tool call mid-run. Wire = literal `elicitation/create`.
- **Scope H (host-local)** — widgets emitted by the agent-shell host itself (startup onboarding, session-level configuration). Wire = a host-local request that *borrows the elicitation schema shape* but is not an MCP `elicitation/create` (no in-flight MCP request to associate with).

Both scopes converge on the *same renderer* (assistant-ui `Data` parts) and the same on-screen affordances; the wire-level distinction matters only for the agent-shell host implementation.

| # | Widget | Scope | Trigger | Wire | Render | Notes |
|---|---|---|---|---|---|---|
| 1 | Single-select question | M | server-side MCP tool calls `elicitation/create` with `enum` of strings | MCP `elicitation/create` request | `data` part `name=question.single` → radio/select card | three-value response (`accept`/`decline`/`cancel`) |
| 2 | Multi-select question | M | MCP tool with `array<enum>` schema | MCP `elicitation/create` | `data` part `name=question.multi` → checkbox card | |
| 3 | Free-text question | M | MCP tool with `string` (+ optional `format`) | MCP `elicitation/create` | `data` part `name=question.text` → text input card | |
| 4 | Yes/no confirmation | M | MCP tool with `boolean` | MCP `elicitation/create` | `data` part `name=confirm` → accept/reject buttons | reuse VIB-142 plan-approval card styling |
| 5 | CWD picker | **H** | host startup or `/cwd` host command | host-local "ask" emitting an elicitation-shaped schema | `data` part `name=picker.cwd` → path picker card | enum seeded from FS scan in agent-shell host |
| 6 | Executor picker | **H** | host settings / first-launch | host-local "ask" | `data` part `name=picker.executor` → radio card | enum sourced from session config |
| 7 | Model picker | **H** | host `/model` or settings | host-local "ask" | `data` part `name=picker.model` → radio card | aliases resolve to provider model ids |
| 8 | (deferred) Opaque setup dashboard | H | host-side credential / OAuth flow | host-local; protocol-level analog is MCP elicitation URL mode | popout iframe; transcript records status sentinel only | v0.2+ — security hardening required |

**Key observation**: scope M is "MCP server-side", scope H is "agent-shell host-side", but the **client-side rendering is identical** — both arrive in the receiving UI as an assistant-ui `Data` part keyed by `name`, with a JSON Schema for the response. v0.1 reduces to "ship 7 small React renderer components + a host-local ask/respond bus that carries the elicitation-shaped envelope; bridge MCP `elicitation/create` into the same envelope when MCP servers are wired up".

---

## 5. Comparison summary

| Pattern | Standardization | Wire shape | Question model | UX | Maturity | v0.1 fit |
|---|---|---|---|---|---|---|
| MCP elicitation | Anthropic spec v2025-11-25 | JSON-RPC + JSON Schema | flat enum/string/bool/number | client-rendered form | production (Nov 2025) | **Recommended** |
| AG-UI interrupt | AG-UI draft (May 2026, evolving) | `RunFinished outcome.type=interrupt` + interrupt object (`interruptId`, `reason`, optional `responseSchema`) | freeform; optional schema-validated | `useInterrupt` hook + resume payload | draft, used in CopilotKit | natural choice if AG-UI transport adopted |
| OpenAI `needsApproval` | OpenAI Responses API | tool approvals dict | yes/no only | tool-call metadata | emerging (2025) | approval-card only |
| Claude artifacts | Claude.ai (implicit) | HTML/React + sandboxed iframe | freeform (whole page) | side-pane preview | stable | C2 territory |
| Vercel AI Elements `Confirmation` | open source (shadcn/ui) | streaming tool-call + metadata | yes/no | inline card | recent (Q4 2025) | visual donor |
| assistant-ui `Data` part | open source library | `{ type: "data", name, data }` in stream | freeform per-name | inline custom React | stable | **rendering layer** |
| AionUi PermissionDialog | ACP (Apache-2.0) | JSON-RPC | task-delegation | modal + sidebar badge | stable | inspiration only |
| deep-chat custom button | property API | declarative | n/a | input-area button | stable | skip |
| Claude Code TUI picker | Ink terminal UI | CLI flag / `/model` | enum | terminal menu | stable | inspiration only |

---

## 6. Recommendations

### Recommended for agent-shell v0.1 PoC

1. **One JSON-Schema-shaped envelope for all basic widgets, two wire scopes** (per §4):
   - **Scope M** — MCP-bound questions: literal **`elicitation/create`** form mode, emitted by an MCP server during a tool call. Use this exactly when an MCP server is in the loop.
   - **Scope H** — host-local onboarding (CWD / executor / model picker, host commands): a host-local "ask" that **borrows the elicitation schema shape** but is not a literal `elicitation/create` request. The client renders both scopes identically.
2. Seven inline widget renderers (single-select, multi-select, free-text, yes/no, CWD/executor/model pickers) — all built on the same Data-part/Interrupt pattern. Visual style donor: Vercel AI Elements `Confirmation`.
3. **Reuse VIB-142 plan-approval card** for the yes/no confirmation case — they're the same shape; don't fork.
4. **assistant-ui `MessagePartPrimitive.Data`** as the renderer (consistent with chat-rendering-layer-spike).

### Defer to v0.2+

- **Opaque setup dashboard** (credential capture, OAuth flows, encrypted state stores, MCP elicitation URL mode). Requires: encrypted state store, OS-keychain integration, replay protection, audit log. Substantial work; not needed for v0.1 PoC ("spawn Claude Code, render conversation").
- **Claude artifacts as question containers** — too heavy for v0.1 questions; revisit in C2 (advanced widgets).
- **AG-UI interrupt** as alt transport — only if/when the project adopts AG-UI end-to-end.

### SKIP

- **deep-chat customButtons** — UI-centric, not agent-emitted; wrong directionality.
- **AionUi ACP / PermissionDialog protocol** — task-delegation oriented; v0.1 is single-agent.
- **OpenAI `needsApproval` as the question protocol** — coarse approvals only.

---

## Sources

- MCP Elicitation spec (v2025-11-25): https://spec.modelcontextprotocol.io/specification/draft/client/elicitation
- WorkOS — MCP elicitation overview: https://workos.com/blog/mcp-elicitation
- Anthropic MCP news: https://www.anthropic.com/news/model-context-protocol
- Claude Help Center — Artifacts: https://support.claude.com/en/articles/9487310-what-are-artifacts-and-how-do-i-use-them
- OpenAI Agents SDK (tools / approvals): https://openai.github.io/openai-agents-python/tools/
- AG-UI interrupt-aware run lifecycle: https://docs.ag-ui.com/drafts/interrupts
- CopilotKit interrupt flow: https://docs.copilotkit.ai/langgraph/human-in-the-loop/interrupt-flow
- Vercel AI Elements: https://elements.ai-sdk.dev/ • https://github.com/vercel/ai-elements
- assistant-ui — `MessagePartPrimitive`: https://www.assistant-ui.com/docs/api-reference/primitives/message-part
- assistant-ui — generative UI / LangGraph: https://www.assistant-ui.com/docs/runtimes/langgraph/generative-ui
- AionUi: https://github.com/iOfficeAI/AionUi
- ACP setup (AionUi wiki): https://github.com/iOfficeAI/AionUi/wiki/ACP-Setup
- deep-chat: https://github.com/OvidijusParsiunas/deep-chat
- Claude Code model configuration: https://code.claude.com/docs/en/model-config
- Obsidian-iCloud plugin (mnott): https://github.com/mnott/Obsidian-iCloud
- Obsidian Secure Store (lvnacy-notes): https://github.com/lvnacy-notes/obsidian-secure-store
- Obsidian Encrypt (meld-cp): https://github.com/meld-cp/obsidian-encrypt
- Obsidian Modals docs: https://docs.obsidian.md/Plugins/User+interface/Modals
- VS Code AuthenticationProvider walkthrough (Elio Struyf): https://www.eliostruyf.com/create-authentication-provider-visual-studio-code/
- Cross-link: `docs/research/area-d-session-chat.md` (assistant-ui rendering, AG-UI events)
- Cross-link: `docs/research/chat-rendering-layer-spike.md` (assistant-ui as the rendering layer)
- Cross-link: VIB-142 plan-approval card (companion implementation)
