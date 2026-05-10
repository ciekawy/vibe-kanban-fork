# A3 — Rich content rendering

**Group:** A — Chat UI nuances
**Sub-issue:** VIB-144 (under VIB-143)
**Date:** 2026-05-10

## Purpose

Rich content rendering covers the four "what's inside a turn body" topics that VIB-142 flagged but did not answer for agent-shell:

1. **Math / LaTeX** — KaTeX vs MathJax, in-stream vs post-stream.
2. **Mermaid diagrams** — when to render, when to leave as a code block, how to lazy-load.
3. **Markdown file previews** — inline files (session-created and accessible to UI/backend), with a clear security boundary.
4. **"Type of content" in the context-usage gauge** — breaking tokens by category (system / messages / tools / files / cached / reasoning).

For each topic we collect what the field does, propose a recommendation for v0.1, and flag what to defer / skip.

## Topic 1 — Math / LaTeX rendering

### Field survey

| Project | Library | Pipeline | Stream timing |
| --- | --- | --- | --- |
| **LobeChat** | KaTeX (`rehype-katex`, `remark-math`) | unified markdown | post-stream (per-block) |
| **LibreChat** | KaTeX (`katex@^0.16.21` + `rehype-katex` + `remark-math`) | unified markdown | post-stream |
| **big-AGI** | (changelog confirms LaTeX rendering; library not disclosed; community references KaTeX) | – | post-stream |
| **NextChat** | KaTeX (via `remark-math`) | unified markdown | post-stream, debounced 600 ms |
| **assistant-ui v0.14** | none built-in (caller's `Text` part) | n/a | n/a |
| **Khoj** | – (org-mode source supported but no in-chat KaTeX wiring documented) | – | – |

**KaTeX vs MathJax — empirics.**

| Property | KaTeX | MathJax |
| --- | --- | --- |
| Bundle size (min+gzip) | ~ 70–100 KB core + fonts | ~ 1.5–3 MB depending on bundle |
| Rendering | Synchronous, no reflow | Asynchronous, can reflow |
| Coverage | TeX-flavored math (most common chat use) | Broader (TeX, MathML, AsciiMath) |
| Accessibility (a11y) | OK (HTML/MathML output) | Stronger (MathML pivot) |

For chat-shell purposes KaTeX wins on bundle and speed. MathJax's broader coverage matters for academic/scientific contexts agent-shell does not target in v0.1.

### In-stream vs post-stream

All surveyed projects render math **post-stream per markdown block** (i.e., once the streaming chunk completes a paragraph or block-fence). Reasons:

1. Tokens stream byte-by-byte; a half-streamed `\frac{` would render as broken math.
2. KaTeX is fast (~10–50 ms typical), so re-rendering on each block close is imperceptible.
3. NextChat additionally debounces (600 ms) to coalesce updates; this is more about Mermaid (heavier) than KaTeX.

### Recommendation for agent-shell v0.1

- **Library:** KaTeX (`katex` + `rehype-katex` + `remark-math`).
- **Pipeline:** route `MessagePartPrimitive.Text` into a `react-markdown` instance with `remarkPlugins=[remarkGfm, remarkMath]` and `rehypePlugins=[rehypeKatex]`. (This is the same stack A1 §B.3 chooses for general markdown.)
- **Timing:** post-stream, per markdown block (`react-markdown` already updates per chunk; `rehype-katex` only runs against complete `$$…$$` / `$…$` matches).
- **Failure mode:** if KaTeX throws (malformed expression), `rehype-katex` falls through to a `<span class="katex-error">` containing the raw source — keep that, do not silently swallow.
- **Bundle:** load KaTeX eagerly. Conditional dynamic import is overhead given the small footprint.

## Topic 2 — Mermaid diagrams

### Field survey

| Project | Mermaid as dep? | Render strategy | Sandbox | Errors |
| --- | --- | --- | --- | --- |
| **NextChat** | yes (`mermaid@^10.6.1`) | inline SVG, debounced 600 ms | none | silent suppression |
| **LobeChat** | not listed; uses `@lobehub/charts` | custom diagram path | – | – |
| **LibreChat** | no built-in mermaid; artifact pipeline can host | custom artifacts | iframe (artifacts) | varies |
| **big-AGI** | yes (changelog mentions mermaid in artifacts) | artifact-style | iframe | ok |
| **deep-chat** | no | n/a | – | – |
| **assistant-ui v0.14** | no | n/a | – | – |

### Trade-offs

- **Library size** — Mermaid is large (~ 600 KB minified). Eager load = wasted budget if no diagram appears.
- **Inline SVG vs iframe** — inline SVG is faster and smaller (no second document), but invites XSS if user-generated content can leak HTML through Mermaid's renderer. Mermaid's docs explicitly recommend iframe sandboxing for untrusted input.
- **Auto-render vs button** — auto-render is friendlier; "Render" buttons are a v0.2-style "save bandwidth on first paint" pattern.
- **Errors** — silent suppression (NextChat) is bad UX. Show the raw source with an inline error message.

### Recommendation for agent-shell v0.1

- **Lazy-load** Mermaid: dynamic `import('mermaid')` on first sighting of a `mermaid` code fence in a turn body. Cache module-level so subsequent diagrams reuse the loaded module.
- **Render mode:** **iframe sandbox** with `sandbox="allow-scripts"`. Mermaid needs scripts to render its SVG; we deny everything else. Pipe Mermaid's emitted SVG into a `srcdoc` HTML scaffold; do not allow `allow-same-origin`.
- **Auto-render** by default. No "Render" button (PoC simplicity).
- **Errors:** on Mermaid parse failure, render the raw fence content as a normal code block with a small `⚠ failed to render diagram: <error>` line above it. Never swallow.
- **Theming:** `mermaid.initialize({ theme: 'default' })` in v0.1; theme tokens come later.

### Sequence-of-events sketch

```mermaid
sequenceDiagram
    participant U as User
    participant T as Turn
    participant L as Lazy loader
    participant M as Mermaid
    U->>T: receives streamed turn
    T->>T: post-stream parse fences
    alt fence lang === "mermaid"
        T->>L: dynamic import("mermaid")?
        L-->>T: module (cached)
        T->>M: render(source)
        alt success
            M-->>T: <svg>...</svg>
            T->>T: wrap in sandboxed iframe
        else parse error
            M-->>T: throw
            T->>T: render code fence + ⚠ inline
        end
    else other lang
        T->>T: render as code block (Shiki)
    end
```

## Topic 3 — Markdown file previews (security boundary)

### Two file classes

We must distinguish two cases:

1. **Session-created files** — produced by the agent during this session (`Bash` writing to `/tmp/foo.md`, `Write` editing repo files). Trust profile: known origin, the same agent we're rendering for.
2. **Any file accessible to UI/backend** — anything under the configured workspace root (or, more dangerously, anywhere on disk if the backend allows it). Trust profile: arbitrary content, including user-uploaded or third-party.

These two need different rendering policies.

### Field survey

| Project | Inline preview | Sandbox | Notes |
| --- | --- | --- | --- |
| **Cursor** | inline + side panel | unknown (closed source) | Files appear as collapsed cards; click to open in editor pane |
| **Cline** | small inline + open in VS Code | – | `MarkdownRow` component; max 10 file refs / message |
| **Aider** | none — file content is *injected as context*, not previewed | n/a | "Open file" via shell only |
| **Obsidian (hover preview)** | inline popup of full doc | none (trusted env) | Wiki-link hover shows rendered MD |
| **big-AGI** | artifact rendering | iframe | Artifacts subsystem already sandboxes |
| **LibreChat** | artifact rendering | iframe | Same as big-AGI |
| **deep-chat** | minimal | n/a | – |

### Render strategy by file type

| MIME / extension | Renderer | Sandbox? |
| --- | --- | --- |
| `.md`, `.markdown` (session-created) | sanitized `react-markdown` (no raw HTML, no scripts) | not strictly needed |
| `.md`, `.markdown` (arbitrary) | sandboxed iframe with sanitized HTML | **yes** |
| `.ts`, `.js`, `.py`, `.rs`, `.go`, `.json`, `.yaml`, `.toml`, etc. | code block via Shiki | n/a (text only) |
| `.png`, `.jpg`, `.webp`, `.svg` (rasters) | `<img>` | n/a (no script) |
| `.svg` (arbitrary, untrusted) | sanitize the SVG (e.g. `DOMPurify` with SVG profile) and render inline; **or** serve from a backend route + render in `<iframe sandbox="">` (sandbox is iframe-only; do not put it on `<object>`) | **yes** |
| `.pdf` | `<iframe>` (with `sandbox=""`) loading a backend-streamed render route; v0.2+ | yes |
| binary / unknown | "Binary file (X bytes), download to inspect" | n/a |

### Sanitization

- Use `rehype-sanitize` with `defaultSchema` (or the `github` schema from `hast-util-sanitize`). Strips `<script>`, dangerous URL schemes, `on*` attributes.
- Never use `dangerouslySetInnerHTML` on agent output without going through sanitize.
- For arbitrary markdown, prefer rendering through a backend-served preview route in an `<iframe>` whose `sandbox` attribute **omits `allow-scripts` and `allow-same-origin`** (omitting `allow-scripts` is what gates JavaScript; an empty `sandbox=""` is the strictest setting). Do not add `allow-popups-to-escape-sandbox` — that token *weakens* the sandbox by letting popups escape parent restrictions, it does not disable scripts. The `sandbox` attribute is also iframe-only; do not place it on `<object>` (see SVG row below).

### Security boundary recommendation for v0.1

- v0.1 is **single-process, no auth, localhost-only**. We accept a wider trust posture for session-created files.
- **In-scope for v0.1:** preview files the **agent created or modified in this session** as inline-rendered markdown / image. This is the 95 % case for chat UX.
- **Out-of-scope for v0.1:** previewing arbitrary files on disk. If the user requests this, surface the path as a copy-to-clipboard chip plus a backend `GET /file?path=…` endpoint (subject to whatever path-allowlist the backend enforces) that streams the file as a download or, for known-safe types, into a sandboxed iframe.
- **Enforcement:** the backend tracks `session.touchedFiles: string[]`; the frontend only renders inline preview for paths in that allowlist. Anything else gets the copy-path / backend-stream fallback.

### Recommendation for agent-shell v0.1

- **Markdown:** `react-markdown` + `remarkGfm` + `remarkMath` + `rehypeKatex` + `rehypeSanitize` + Shiki for fenced code.
- **Images:** plain `<img>` for files in the session-touched allowlist; copy-path chip + backend stream link otherwise.
- **Code files:** Shiki, no sanitize needed (text-only output to a pre/code block).
- **Other:** "binary / unsupported" placeholder with copy-path + backend-stream affordances.

### State diagram of the preview policy

```mermaid
stateDiagram-v2
    [*] --> ReceivePart
    ReceivePart --> ResolveType
    ResolveType --> Markdown: .md
    ResolveType --> Image: .png/.jpg/.svg(raster)
    ResolveType --> Code: .ts/.py/...
    ResolveType --> Other
    Markdown --> InAllowlist: path in session.touchedFiles?
    InAllowlist --> InlineMD: yes
    InAllowlist --> CopyPathOrStream: no
    Image --> InlineImg
    Code --> InlineCodeBlock
    Other --> CopyPathOrStream
    InlineMD --> [*]
    InlineCodeBlock --> [*]
    InlineImg --> [*]
    CopyPathOrStream --> [*]
```

## Topic 4 — "Type of content" in the context-usage gauge

### Today's VK gauge

`packages/ui/src/components/ContextUsageGauge.tsx` displays `total_tokens / model_context_window` with 4-tier status (low/medium/high/critical at 50/75/90 %). It does **not** break tokens by category. The interface is:

```ts
export interface ContextUsageInfo {
  total_tokens: number;
  model_context_window: number;
}
```

`total_tokens` here is **authoritative** and is computed by the backend executor. Specifically, `crates/executors/src/executors/claude.rs:1853-1858` derives it as `input_tokens + cache_creation_input_tokens + cache_read_input_tokens + output_tokens` — i.e., cache-read tokens **are** counted toward the gauge denominator. agent-shell should preserve that contract: any breakdown introduced below is **informational** and must not silently change how `total_tokens` is computed.

### Field survey of category-aware tracking

| Source | Categories surfaced | Where displayed |
| --- | --- | --- |
| **Anthropic SDK `usage`** | input, output, cache_creation, cache_read | per-message API response |
| **OpenAI SDK `usage`** | prompt, completion, total | per-message API response |
| **Aider `/tokens` cmd** | system, chat history, repo maps, per-file | CLI command output |
| **Codex CLI `/usage`** | total / prompt / completion | CLI command output |
| **Claude Code statusline** | total used vs. window (community-observed) | terminal status line |
| **AnythingLLM** | total | UI sidebar |
| **Cline** | total cost / total tokens | UI header |

Aider's split (`system`, `chat history`, `repo maps`, `per-file`) is the most useful **conceptual** model: it ties tokens to *why* they're consumed, which is the question users actually ask ("why am I burning context?").

### Proposed agent-shell gauge model

Extend `ContextUsageInfo` with an **informational** category breakdown that does **not** change the denominator semantics:

```ts
// Each field is null when not measured (so we can distinguish "not tracked"
// from "tracked, currently zero"). Optional ? on the property is reserved
// for future-only fields the SDK may not yet expose at all.
export interface ContextUsageBreakdown {
  system: number | null;          // system prompt + persona
  messages: number | null;        // user + assistant message history
  tools: number | null;           // tool definitions + descriptions
  files: number | null;           // files attached / read in this session
  cache_read: number | null;      // tokens served from prompt cache (subset of total_tokens)
  cache_creation: number | null;  // tokens written to cache this turn (subset of total_tokens)
  reasoning?: number | null;      // future field; absent until SDK exposes
}

export interface ContextUsageInfo {
  total_tokens: number;             // authoritative (matches today's executor derivation)
  model_context_window: number;
  breakdown?: ContextUsageBreakdown;
}
```

Rules:

- **`total_tokens` is the gauge's denominator-input as today** — backend-derived from the executor's usage payload (e.g., for Claude: `input_tokens + cache_creation_input_tokens + cache_read_input_tokens + output_tokens`). **Do not redefine it from the breakdown.**
- **`breakdown` is informational only** — it explains "where the tokens went" but does not replace `total_tokens`. The breakdown rows do not need to sum to `total_tokens` exactly (because some categories overlap — e.g. `cache_read` is a *subset* of the input tokens already counted in `total_tokens`, surfaced separately so users see how much of their context is served at cache-rate).
- **`null` means "not measured" in this build**; the UI renders `—` for null. Real zeros render as `0`.
- **`reasoning?`** is reserved (the property may be absent entirely until the SDK exposes it).
- **`breakdown` is optional** — when missing, the gauge falls back to today's single-bar UX with no behavioural change.

### UI variants

**Desktop (default):** single circular gauge as today, with a tooltip / popover showing the category breakdown:

```text
Context: 45% (45K / 100K)

  system     ▓░░░░░░░░░░░     2K
  messages   ▓▓▓▓▓░░░░░░░    25K
  tools      ▓░░░░░░░░░░░     3K
  files      ▓▓▓░░░░░░░░░    12K
  cache read ▓░░░░░░░░░░░     3K (free)
  reasoning  ─░░░░░░░░░░░     —
```

**Desktop (advanced):** stacked horizontal bar chart inline next to the gauge.

**Mobile (VIB-47):** gauge by default; **tap** opens a bottom-sheet overlay with the breakdown. **Never hover-only.** This is the same primitive as A2 §3 — one tap pattern across both per-turn footers and the global gauge.

### Recommendation for agent-shell v0.1

- **Carry the breakdown in `ContextUsageInfo` from day one.** Even if v0.1's backend only fills `messages` + `cache_read` + `cache_creation` (Anthropic SDK natively), the structure is in place. Categories that are not tracked are `null` and render as a `—` row (so users see "not measured" vs "measured at zero" unambiguously).
- **Preserve today's gauge denominator semantics** — `total_tokens` continues to come from the executor's authoritative computation; the breakdown is overlay/explanation, not the source of truth.
- **Render the gauge** today (port from VK shape — see A1 §A.3).
- **Tooltip / bottom-sheet breakdown** when `breakdown` is present; fall back to total-only when not.
- **Tap-to-reveal on mobile** (no hover-only). The same chevron/toggle primitive as the per-turn footer (A2 §3).

### Backend contract sketch

The Bun backend computes `breakdown` from:

- `system`: tokens of the static system prompt (compute once per session).
- `messages`: rolling sum from the message log (Anthropic `usage.input_tokens` + `usage.output_tokens` minus cache).
- `tools`: tokens of each tool definition (compute once on session start).
- `files`: count of `Read` / `Write` / `Edit` tool argument tokens — this is approximate; Anthropic SDK does not break it down server-side.
- `cache_read` / `cache_creation`: read directly from `usage.cache_read_input_tokens` / `cache_creation_input_tokens`.
- `reasoning`: TBD.

Emit the breakdown as a **separate `ActivityDelta` event** alongside the run-lifecycle events (`RunStarted` / `RunFinished` / `RunError`), per the AG-UI event taxonomy summarised in `docs/research/area-d-session-chat.md` (`token_usage_info → ActivityDelta (or Custom)`; run lifecycle events are distinct). If the implementation prefers, a `Custom` event with an explicitly-named type is acceptable. **Do not nest the breakdown inside `RunFinished` payloads** — that would conflate two event families.

## Recommended for agent-shell v0.1 PoC

Build:

- **react-markdown + remarkGfm + remarkMath + rehypeKatex + rehypeSanitize + Shiki** stack — S.
- **Mermaid lazy-loaded, iframe-sandboxed, auto-render with inline error fallback** — S.
- **Session-touched-file allowlist** for inline preview (`session.touchedFiles: string[]`) — XS.
- **Inline preview** for markdown / image / code in that allowlist; copy-path chip + backend-stream fallback otherwise — XS.
- **Context gauge** (port VK shape) — S (covered jointly with A1 §A.3).
- **Breakdown shape** (`ContextUsageInfo.breakdown`) wired through the backend — XS, plus per-category accounting (S).

## Defer to v0.2+

- **Arbitrary-file preview** (anything outside the session-touched allowlist), with a stronger sandboxing posture and explicit user opt-in.
- **PDF preview** via backend-streamed render or pdf.js — gated on demand.
- **Image preview lightbox** (full-screen viewer).
- **Per-tool token attribution** in the gauge breakdown — depends on tool aggregation (B.2 in A1).
- **`reasoning` tokens** wired through when Anthropic SDK exposes the field.
- **Mermaid theming** to follow the agent-shell theme tokens.
- **`<deep-chat>`-style chart components** — possibly never; needs a real product reason.

## SKIP

- **MathJax.** KaTeX is the right call for chat-shell budgets and use cases; MathJax's coverage advantage is irrelevant here.
- **Lexical-based rendering of session messages.** A1 §B.3 covered this — heavyweight, no upside.
- **Inline rendering of arbitrary files outside the session-touched allowlist** in v0.1. Defer with a clear security model.
- **Arbitrary HTML in chat content.** Always sanitize. Never `dangerouslySetInnerHTML` directly.

## Cross-references

- `experiments/agent-shell/docs/research/group-A-chat-ui-nuances/A1-library-gaps-addendum.md` — A.3 (context gauge), B.3 (markdown stack).
- `experiments/agent-shell/docs/research/group-A-chat-ui-nuances/A2-per-turn-metadata.md` — Topic 4 of this doc complements A2's per-turn metadata (one is *aggregate* tokens, one is *per-turn*).
- `docs/research/area-d-session-chat.md` — assistant-ui currency; AG-UI `ActivityDelta` semantics for emitting the breakdown.
- `docs/research/chat-rendering-layer-spike.md` — Phase 1.F (token_usage_info handling in VK today) for the VK-side reference.
