# C2 — In-chat widgets ADVANCED

> Group C deliverable for VIB-146. Companion to C1 (basic widgets) and C3 (concurrent + A2A multiplex). **Medium priority** for the agent-shell PoC — most C2 capabilities are v0.2+ territory.

## Scope

Rich, computational, and sandboxed widgets in the chat transcript:

- **Charts** (bar/line/area/scatter) emitted from agent output.
- **Calculators / interactive computational widgets** — agent emits a small computational app the user can poke.
- **Custom apps / mini-apps** in chat — Claude artifacts pattern, Codex skills, MCP Apps extensions.
- **Sandboxing** — iframe vs Shadow DOM vs Trusted Types vs WASM, decisively.

Out of scope:

- Basic question/dialog widgets → C1.
- Concurrent input + A2A multiplex → C3.

## TL;DR for agent-shell v0.1 PoC

| Capability | Tech | v0.1 verdict |
|---|---|---|
| Inline charts (≤100 points, ≤3 series) | **Recharts** rendered in the host page (no iframe) for simple charts; `Vega-Lite` JSON in a sandboxed iframe for richer specs | v0.1: Recharts. Defer Vega-Lite to v0.2. |
| Calculators / interactive React snippets | Sandboxed iframe + CSP, **no** local script eval | Defer to v0.2 |
| MCP Apps mini-apps | MCP Apps spec (GA Jan 2026) — `_meta.ui.resourceUri` | Defer to v0.2; *adopt the model* in v0.1 design |
| Sandboxing default | iframe `sandbox=""` (deny everything) + opt-in flags + CSP + Trusted Types | Yes — set the architecture even if no widgets ship in v0.1 |
| Shadow DOM | Style isolation only — never for untrusted source | Don't use for AI-generated content |
| WASM sandbox (Pyodide / Deno) | Memory-isolated execution of agent-emitted code | Defer to v0.2/v0.3 |

**Architectural verdict**: v0.1 ships **Recharts** for simple charts and reserves a single iframe widget slot reusing the C1 elicitation transport for non-secret data. Everything else (calculators, MCP Apps, advanced charting, WASM) is v0.2+ — but **set the iframe + CSP architecture in v0.1 so v0.2 widgets drop in without retrofitting**.

---

## 1. Claude artifacts (advanced)

The most mature deployed pattern for "agent-emitted mini-app in chat".

- **Sandboxing**: artifacts run in an iframe with strict CSP. Whitelisted CDNs (e.g. `cdnjs.cloudflare.com`) for script imports; no `localStorage` / `sessionStorage`; no parent-DOM access; no `<form>` `onSubmit` in React mode; cross-origin isolation per frame.
- **Supported runtimes**: React (JSX), Mermaid, raw HTML/SVG, Markdown, PDF preview.
- **Lifecycle**: artifacts re-render across turns within a single session/browser context. Stateless across sessions. No multi-file projects. April 2026 added **Live Artifacts** with external data binding (still iframe-bound).
- **Integration model**: split-pane preview + iterate ("adjust colors", "add a button") — a *side surface* to the chat, not always inline.

**For agent-shell PoC**:

- The *protocol* is Claude-internal — no public spec; cannot be reused directly.
- The *pattern* (iframe + CSP + whitelist + React renderer) is the de-facto standard. Adopt the architecture, not the exact API.
- Don't re-invent — **MCP Apps** (below) is the public-spec evolution of this pattern.

**v0.1 verdict**: pattern donor only. **v0.2+** for "agent emits a custom React component to the user".

## 2. MCP Apps — the standardized "in-chat mini-app" protocol

MCP Apps is the **first official MCP extension** (GA January 2026; spec: `modelcontextprotocol.io/extensions/apps/overview`; reference repo: `github.com/modelcontextprotocol/ext-apps`).

**Wire format**: tools declare `_meta.ui.resourceUri` pointing to a `ui://` resource. The host fetches the HTML bundle and renders it in a sandboxed iframe.

```json
{
  "tool": "chart_builder",
  "_meta": {
    "ui": {
      "resourceUri": "ui://server/charts/dashboard"
    }
  }
}
```

**Communication**: bidirectional JSON-RPC 2.0 over `postMessage`. The iframe's `MessageChannel` is the only path back to the host. All messages are auditable (every JSON-RPC call is logged).

**Security**: iframe `sandbox` (restrictive permissions), CSP enforcement, optional per-tool user consent.

**Host adoption (May 2026)**: Claude, ChatGPT, VS Code Insiders, Goose, Postman.

**For agent-shell**:

- **Strong recommendation**: design the v0.1 widget transport so that *adding MCP Apps is a single shim*. Specifically: an `iframe` slot in the assistant-ui `Data` part that loads a `ui://` resource via `postMessage` proxy.
- v0.1 doesn't need to *implement* MCP Apps — it just needs not to *prevent* it.
- The MCP Apps audit-log property is a nice-to-have for compliance; align with it.

**v0.1 verdict**: skip implementation. **Adopt the architectural shape** so v0.2 = drop-in.

## 3. Codex skills

Codex Skills (December 2025) are task-specific capability packages (folders of instructions, resources, scripts) that extend Codex agents. Multi-step state, scheduled work across days, prompt-keyword (`/skills`) or implicit invocation.

**No dedicated chat widget**. The agent orchestrates internally; user sees a skill output in the transcript like any tool result.

**For agent-shell**: not a widget protocol. Skip. Relevant to executor adapters, not widget rendering.

## 4. Mastra Studio inspector UI

Mastra Studio (`localhost:4111`) integrates with AI SDK UI. Recent (Feb 2026) added OM (observation/reflection-marker) UI inline in chat plus an OM panel for token tracking. **Does not natively support inline widgets in agent conversations** beyond OM markers as of May 2026.

**For agent-shell**: Mastra is an alternate backend orchestration framework, not a widget pattern donor. Skip for C2 purposes.

## 5. Vercel AI SDK Elements (advanced)

Beyond `Confirmation` (covered in C1), AI Elements ships ~20 components on shadcn/ui:

- `Reasoning` — chain-of-thought / extended thinking display.
- `Sources` — citations / references.
- `Message`, `MessageContent`, `MessageResponse` — streaming message display.
- `Queue`, `QueueItem` — pending-action queue.
- `Task`, `TaskContent`, `TaskItemFile` — structured task representation.
- `ModelSelector` — dynamic model switching.

There is **no fixed `<Branch>` / `<Inline>` / `<Reasoning>` ornament set**; components are composed from primitives and customisable in your codebase (installed to `@/components/ai-elements/`).

**For agent-shell**: pattern donor for visual style and a few specific widgets (`Reasoning`, `Sources`, possibly `Task`). The component model is shadcn-style — copy components into your codebase, don't depend on the library.

**v0.1 verdict**: Reasoning and Sources components are useful in v0.1 for CoT display and citation-style widgets. Charts: not provided by Elements; need a separate chart library.

## 6. Sandboxing — the deciding question for C2

| Approach | Script isolation | DOM isolation | Storage isolation | Overhead | Best for |
|---|---|---|---|---|---|
| **iframe + CSP + `sandbox=""`** | yes | yes | yes | medium | **default for any untrusted AI-emitted HTML/JS** |
| Shadow DOM | **no** (inherits parent JS) | style-only | no | low | trusted UI components from your own code |
| Trusted Types (W3C) | mitigation layer | n/a | n/a | low | XSS prevention paired with CSP; not standalone |
| WASM sandbox (Pyodide / Deno / WASI Preview 2) | yes (memory-isolated) | yes (no DOM access) | yes | high | sensitive agent-generated code execution (calculators, Python) |

### Practical recommendations

- **Default for AI-rendered HTML/JS/React**: `sandbox=""` iframe, additive flags only when needed (`allow-scripts`, never `allow-same-origin` together with `allow-scripts`), strict CSP per frame, postMessage as only host channel.
- **Shadow DOM**: only for *your own* UI components where the goal is style isolation. Never for agent-emitted source — script isolation is missing.
- **Trusted Types** (Chrome, Firefox 148+): now widely available. Forces every dynamic-HTML sink (innerHTML, document.write) through a sanitizer policy. Adopt as a defense-in-depth layer regardless of iframe use.
- **Firefox Sanitizer API** (Feb 2026): browser-built-in HTML sanitizer; complements Trusted Types.
- **WASM**: overkill for passive charts (Recharts/Vega-Lite handle declarative inputs). Reserve for v0.2+ if the agent emits *executable* code (Python in a sandbox via Pyodide; JS in a Deno isolate).

### Typical CSP for an agent-shell widget iframe

```
default-src 'none';
script-src 'self' https://cdnjs.cloudflare.com;
style-src 'self' 'unsafe-inline';
img-src 'self' data: https:;
connect-src 'self';
frame-ancestors 'self';
```

(`'unsafe-inline'` for styles is acceptable; `'unsafe-eval'` is **not**.)

### Anti-patterns

- Shadow DOM alone for untrusted content → script can break out.
- `sandbox` without `'allow-scripts'` and you actually *want* scripts → effectively disabled. Be explicit.
- `'allow-same-origin'` + `'allow-scripts'` together → cancels the sandbox; treat as "no sandbox at all".
- CSP `'unsafe-eval'` in a widget frame → defeats the purpose of running agent-generated code in there.

## 7. Charting libraries comparison

| Library | Bundle | Declarative spec | AI-emit friendliness | Maturity | Verdict |
|---|---|---|---|---|---|
| **Recharts** | ~50 KB | JSX components | medium (agent emits JSX) | v2+ stable | **v0.1 default for ≤100 pts, ≤3 series** |
| Chart.js | ~30 KB | config objects (JSON-ish) | high | v4+ tree-shakable | v0.2 fallback if JSX is awkward |
| **Vega-Lite** | ~500 KB | **pure JSON grammar** | **highest** | v5+ stable | **v0.2+: best for AI-emitted specs** |
| Observable Plot | ~150 KB | declarative JS | medium | v1+ mature | v0.2+ for advanced statistical plots |
| D3 | ~100 KB | imperative | low | v7+ | skip for chat widgets |

**Trade-off**: Vega-Lite is the best for AI-emitted specs (pure JSON in, picture out — no JSX generation), but its bundle is large. For v0.1 the agent-shell ships Recharts (small, fast, agents can emit a JSON shape that maps to a thin React adapter). v0.2 introduces Vega-Lite for cases where the agent wants more than Recharts can express.

**Recommendation**: define a small "chart spec" schema at v0.1 (`{ kind: bar|line|area|scatter; data: [...]; encoding: {x, y, series} }`) that maps to Recharts JSX in the host. This shape is also a near-subset of Vega-Lite, so v0.2 swaps the renderer without changing the agent-side emission.

## 8. The MCP elicitation overlap

C1 grounds basic widgets on MCP `elicitation/create`. The same protocol can carry richer prompts via JSON Schema for arrays/nested objects — but the spec restricts schemas to flat primitives. For C2 widgets the agent-shell needs a *different* protocol:

- Agent emits a **tool result** containing a UI-bearing payload.
- The host renders the payload in an iframe (Claude artifacts / MCP Apps style).
- For Recharts: a `data` part `{ type: "data", name: "chart", data: <chart-spec> }` mapped to a React renderer in the host (no iframe needed for trusted/library renderers).
- For untrusted/agent-generated React: `data` part `{ type: "data", name: "app", data: { src: "ui://...", initial: {...} } }` mapped to an iframe loader.

Treat C1 (elicitation) and C2 (rich widgets) as **two distinct protocols** at the wire level. Conflating them is what makes solutions like Claude artifacts hard to extend.

## 9. Recommendations

### Recommended for agent-shell v0.1 PoC

1. **Recharts** in the host (not iframe-sandboxed) for simple charts emitted as JSON specs by the agent. Define a small chart-spec schema; map to Recharts JSX in the host.
2. **`Reasoning`** + **`Sources`** components from Vercel AI Elements (copied into the codebase, shadcn-style) to render extended-thinking and citation widgets in v0.1. (These are widely useful even before any "advanced widgets" ship.)
3. **Architectural sandboxing posture set in v0.1 even though no advanced widgets ship**: iframe `sandbox=""` + CSP + `postMessage` + Trusted Types policy. Reserve a single `<IframeWidget>` slot in the agent-shell rendering layer keyed by `data` part `name` so v0.2 widgets drop in.
4. **Widget-rendering split**: trusted (host renders directly with React libs like Recharts) vs untrusted (iframe + MCP Apps protocol). Don't mix — v0.1 only ships trusted; v0.2 adds untrusted iframe path.

### Defer to v0.2+

- **MCP Apps** integration — implement the `ui://` resource fetch + `postMessage` JSON-RPC bridge once v0.1 is shipping and there's a real need.
- **Calculators / interactive computational mini-apps** — needs sandbox iframe + agent-emit trust model.
- **Vega-Lite** for richer charting.
- **WASM (Pyodide / Deno)** for AI-emitted executable code.
- **Multi-file artifacts** (Claude added "Live Artifacts" April 2026 — same concept; defer until users actually ask).

### SKIP

- **Mastra Studio** — backend orchestration framework, not a widget pattern donor in our context.
- **Codex Skills** — about agent capabilities, not chat widgets.
- **Shadow DOM for untrusted content** — wrong tool; script isolation is missing.
- **Direct `'unsafe-eval'` in any widget frame** — defeats the sandbox.

## 10. Comparative summary

| Capability | Tech | Spec status | Sandboxing | Bundle / cost | v0.1 | v0.2+ |
|---|---|---|---|---|---|---|
| Simple charts | Recharts | open source | host-rendered (trust) | ~50 KB | ✅ | ✅ |
| Statistical / multi-mark charts | Vega-Lite | open source | host-rendered | ~500 KB | — | ✅ |
| Chain-of-thought / sources | AI Elements `Reasoning`, `Sources` | open source | host-rendered | small | ✅ | ✅ |
| Calculator / interactive mini-app | iframe + CSP + Trusted Types | de facto | sandbox iframe | medium | — | ✅ |
| Standardized agent-emitted apps | **MCP Apps** | MCP ext (Jan 2026 GA) | sandbox iframe | medium | — | ✅ |
| AI-emitted executable code | WASM (Pyodide / Deno / WASI) | mature | WASM | high | — | v0.2/v0.3 |
| Full React artifact | Claude artifacts pattern | proprietary | sandbox iframe | medium | — | rebuild as MCP Apps |
| Style-only isolation in trusted UI | Shadow DOM | Web Components | n/a | low | ✅ (for host UI) | ✅ |

## Sources

- Claude artifacts overview: https://support.claude.com/en/articles/9487310-what-are-artifacts-and-how-do-i-use-them
- Claude artifacts April 2026 update: https://www.shareduo.com/blog/claude-artifacts
- MCP Apps spec overview: https://modelcontextprotocol.io/extensions/apps/overview
- MCP Apps blog post: https://blog.modelcontextprotocol.io/posts/2026-01-26-mcp-apps/
- MCP ext-apps reference repo: https://github.com/modelcontextprotocol/ext-apps
- Codex Skills (OpenAI): https://developers.openai.com/codex/skills
- Mastra changelog 2026-02-04: https://mastra.ai/blog/changelog-2026-02-04
- Vercel AI Elements: https://elements.ai-sdk.dev/ • https://github.com/vercel/ai-elements
- AI Elements changelog (introducing): https://vercel.com/changelog/introducing-ai-elements
- web.dev — sandboxed iframes: https://web.dev/articles/sandboxed-iframes
- web.dev — Trusted Types: https://web.dev/articles/trusted-types
- NVIDIA — sandboxing agentic AI with WebAssembly: https://developer.nvidia.com/blog/sandboxing-agentic-ai-workflows-with-webassembly/
- Firefox 148 Sanitizer API: https://cyberpress.org/mozilla-releases-firefox-148/
- Recharts: https://recharts.org
- Vega-Lite: https://vega.github.io/vega-lite/
- Observable Plot: https://observablehq.com/plot/
- Chart.js: https://www.chartjs.org/
- Cross-link: `C1-widgets-basic.md` (basic-widget protocol on MCP elicitation)
- Cross-link: `docs/research/area-d-session-chat.md` (broader rendering layer)
