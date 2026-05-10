# A2 — Per-turn metadata UI

**Group:** A — Chat UI nuances
**Sub-issue:** VIB-144 (under VIB-143)
**Date:** 2026-05-10
**Cross-links:** **VIB-45** (timestamps + duration for chat messages/turns), **VIB-47** (mobile context-usage tap-not-hover)

## Purpose

Per-turn metadata is the always-on, often-secondary information attached to each message/turn:

- **time of turn** — relative ("2m ago") and absolute ("14:23:01" / ISO 8601)
- **execution duration** — how long the turn took, end-to-end
- **tokens used** — input / output / cached / reasoning, per turn
- **agent identity** — which executor (Claude Code, Codex, Gemini, …) handled this turn
- **model identity** — which model variant (`claude-opus-4-7`, `gpt-5.5`, …)

VK's chat surface today shows almost none of these inline (token usage is aggregated in a header gauge, not per turn). This doc surveys how the field handles each, recommends patterns for agent-shell v0.1, and **explicitly cross-links VIB-45 + VIB-47** so the implementing session can pick up directly.

This is research-only. No implementation here.

## Cross-link to existing tracker issues

- **VIB-45 — timestamps + duration for chat messages/turns**: this doc is the design substrate. The recommendations in §6 below should be the starting point for VIB-45's implementation spec.
- **VIB-47 — mobile context-usage tap-not-hover**: directly addressed in §3 (mobile metadata) and §4 (anti-patterns). Hover-only metadata is identified as the anti-pattern; tap-to-reveal via a footer toggle is the recommendation.

VIB-144 does not implement either issue; it surfaces patterns and recommendations so VIB-45/VIB-47 can be scoped from a unified design.

## 1. Inline timestamp patterns

### Survey

| Project | Primary in UI | Secondary surface | Mobile behaviour |
| --- | --- | --- | --- |
| **Claude.ai** | None inline in active chat | Relative ("2h ago") in conversation list; absolute via export | Same; timestamps deprioritized |
| **Cursor** | None inline (May 2026 changelog confirms turn-level changes are about cost/usage, not time) | Hover/tooltip on bubbles in some views | Cursor is desktop-only |
| **Continue.dev** (`gui/src/pages/gui/Chat.tsx`) | None inline; routes timing to a debug console (`continue.enableConsole`) | Console panel | N/A (VS Code) |
| **Cline** (`webview-ui/src/components/chat`) | Cost/tokens always visible; timestamps not surfaced inline | – | N/A (VS Code) |
| **GitHub Copilot Chat** | None inline (panel UX) | Hover tooltip on some bubbles | Mobile chat exists in GitHub mobile app; no per-message timestamps observed |
| **Aider** (`.aider.chat.history.md`) | Absolute date headers per session (`# 2026-05-10 …`); no per-turn timestamps in transcript | Per-turn data hidden in `.aider.input.history` | CLI / log-based |
| **Mastra Studio** | Per-step timing in inspector (right panel), not inline in chat | Inspector panel | Desktop-first |
| **HuggingChat** (`chat-ui` v0.9.x) | No per-turn timestamp inline; relative on conversation list | Backed by Mongo with ISO 8601 stored | Responsive; same pattern |

**Synthesis.** The dominant pattern is **no inline timestamp on the active turn**, with a relative timestamp in the conversation list and absolute available via tooltip/export/log. Live chat is read in real time; "2m ago" added to a row a user is actively reading is noise.

### Recommendation for agent-shell v0.1

- Active thread: **no per-turn timestamp visible by default**.
- Thread list (sessions): **relative on item** (`"2m ago"`, `"yesterday"`), **absolute on hover/tap** via `<time datetime="…" title="ISO 8601">` attribute.
- Inside the thread footer (collapsed): show absolute timestamp + duration when "show details" is toggled (see §3).
- Always include `datetime="…"` attribute on every `<time>` element so accessibility tooling and copy/paste give ISO 8601, regardless of visible label.

## 2. Hover/tap-to-reveal stats — desktop pattern

### Survey

Three meaningful patterns surface across the field:

1. **Always-visible cost row** (Cline). A persistent header above the composer shows total tokens + cost for the task, updated every turn. Per-turn breakdown not surfaced.
2. **Inspector panel** (Mastra Studio, LangSmith). Per-turn duration + tokens + cost in a separate sidebar that the user explicitly opens. Best for observability/debugging contexts; not always-on.
3. **Expandable footer** (none of the surveyed projects do this cleanly today). Per-turn footer collapsed by default, expands on click. This is the pattern this doc recommends.

| Project | Pattern | Surfaces | Notes |
| --- | --- | --- | --- |
| Cline | Always-visible header (task-level) | total tokens, cost | No per-turn breakdown |
| Continue.dev | Debug console (opt-in) | model logs, latency | Opt-in via setting |
| Mastra Studio | Inspector panel | per-step duration + tokens + tool args | Right-panel, click-to-open |
| LangSmith | Run table | duration, tokens, cost per run; expandable detail | Observability, not chat-active |
| Cursor | Cost/usage UI in composer area (May 2026) | spend management, model controls | Implementation hidden; appears to be header-level |
| LobeChat | Per-message tooltip on hover | model + token count | Hover-only — fails on mobile |
| LibreChat | Per-message footer (small) | model, tokens, latency | Always-visible, very compact |
| AionUi | Per-session inspector | tokens, model — varies per CLI | Not per-turn |

### Recommendation for agent-shell v0.1

Pick the **expandable footer** pattern (collapsed by default). On desktop:

```text
┌───────────────────────────────────────────┐
│ [agent-icon] Claude • Sonnet 4.6          │  ← turn header (always visible)
│                                           │
│ <message body (markdown, code, tool       │
│  cards) renders here>                     │
│                                           │
│ ▾ details                                 │  ← single chevron, ARIA expandable
└───────────────────────────────────────────┘
```

Clicking `▾ details` expands:

```text
│ 14:23:01 (1.2 s)                          │
│ tokens  in 312 · out 184 · cached 1024 ·  │
│         reasoning 67                      │
│ cost    $0.0034                           │
```

Why this shape:

- **Header line** carries agent + model identity so the user can tell which model produced which turn at a glance (essential when v0.2 introduces multiple executors).
- **Collapsed-by-default footer** does not waste real estate on the 95 % case (user is reading, not auditing).
- **One toggle** keeps the keyboard story simple (Tab to chevron, Enter/Space to expand).
- Persist the per-thread "details visible by default" preference in `localStorage` (XS effort).

## 3. Mobile-friendly variant (no hover) — VIB-47 substrate

The hover anti-pattern is real. Three paths forward for mobile:

| Pattern | Pros | Cons | Verdict |
| --- | --- | --- | --- |
| **Tap turn header to expand footer** | Identical UX to desktop chevron; single mental model | Slightly larger tap target needed | **Recommended** |
| **Long-press for action sheet** | Native-feeling on iOS / Android | Hidden discoverability; conflicts with iOS context menu | Skip |
| **Swipe-up bottom sheet** | Maximizes screen space | Heavier interaction; unfamiliar in chat contexts | Skip for v0.1 |

**Recommendation:** the same expandable footer as desktop. Tap the chevron (or anywhere on the turn header) to toggle.

Concrete rules:

1. Touch target minimum 44 × 44 pt (Apple HIG) / 48 × 48 dp (Material).
2. The chevron region must be ≥ that size even if the visual icon is smaller — pad the click area.
3. On `< 768 px` viewport, hide the agent/model badge text by default; show on expand. (Saves ~30 px of header height.)
4. Never use `:hover` for primary information. `:hover` may add visual feedback only.
5. If a tooltip is desired (e.g., on the icon), use Radix `<Tooltip>` with `delayDuration={0}` so it works on tap. Better: replace the tooltip with the same expand action.

This is the substrate **VIB-47** is asking for. The same primitive ("expand footer on tap") naturally also unblocks the context-usage gauge mobile UX (see A3 Topic 4).

## 4. Anti-patterns observed

1. **Hover-only metadata.** LobeChat per-message hover tooltip is unreachable on mobile. Don't.
2. **Always-visible 6-field metadata row.** Pushes content below the fold on mobile. Collapse by default.
3. **Relative timestamp without ISO 8601 fallback.** "2m ago" is ambiguous across timezones. Always pair via `<time datetime="…">`.
4. **Mixing turn timestamp and turn duration into one field.** "1.2s · 14:23:01" reads worse than two labelled fields.
5. **Hiding token cost in a debug panel only.** Continue.dev's pattern is fine for advanced users but loses transparency for casual users.
6. **Auto-collapsing the footer the moment streaming finishes.** If the user expanded it during streaming, leave it expanded until they collapse it.

## 5. Token breakdown (input / output / cached / reasoning)

### Survey of the four-category model

The Anthropic SDK is the most expressive standard we'll see in v0.1:

```python
message.usage = Usage(
    input_tokens=312,
    output_tokens=184,
    cache_creation_input_tokens=0,
    cache_read_input_tokens=1024,
)
```

(Reasoning tokens are roadmapped but not exposed in the May 2026 SDK.)

| Project | Categories surfaced |
| --- | --- |
| Anthropic SDK | input, output, cache_creation, cache_read |
| OpenAI SDK | prompt, completion, total |
| Codex CLI `/usage` | total, prompt, completion (no cache breakdown) |
| Aider `/tokens` | system, chat history, repo maps, per-file |
| LobeChat | per-message: model + total only |
| Cline | total tokens (task-level), no breakdown per turn |
| AnythingLLM | total only |
| Claude Code statusline | (not source-verified) — observed: total context used vs. window |

The four-category model **input / output / cached / reasoning** chosen for VIB-144 maps cleanly onto Anthropic's usage shape (with `cached = cache_read_input_tokens` and `reasoning` reserved for future). It is a good superset.

### Recommendation for agent-shell v0.1

Display in the expandable footer (one line each):

```text
tokens   in 312 · out 184 · cached 1024 · reasoning —
cost     $0.0034
```

Rules:

- Use `·` separator (compact, scannable).
- Render `—` (em-dash) when a category is unavailable for the current model — never `0` (zero is a real value when caching is on).
- K/M formatting at thresholds matching VK's `ContextUsageGauge` (≥1 000 → "K", ≥1 000 000 → "M") for visual consistency.
- Cost is computed in the backend and emitted as a string (currency formatting is the backend's concern).

## 6. Recommendations for agent-shell v0.1 PoC

The combined per-turn metadata UI:

### 6.1 Turn header (always visible)

```text
[icon] Agent • Model      ▾
```

- `[icon]` is the executor identity (Claude/Codex/Gemini/etc. — single-CLI in v0.1, but the slot exists).
- "Agent" is human-readable name (e.g. "Claude").
- "Model" is the model variant (e.g. "Sonnet 4.6").
- `▾` is the disclosure chevron — only shown when there is at least one footer datum to reveal (so empty turns don't look interactive).

### 6.2 Turn body (always visible)

The actual message — markdown, code, tool cards (covered by A3).

### 6.3 Turn footer (collapsed by default)

```text
ABS_TIMESTAMP (DURATION)
tokens   in N · out N · cached N · reasoning N
cost     $X.XXXX
```

- ABS_TIMESTAMP renders the local time, with `<time datetime="ISO_8601">` for accessibility / copy.
- DURATION uses ms < 1 s ("412 ms"), s with one decimal otherwise ("1.2 s"), ms+s for ≥ 60 s ("1m 02s").
- Tokens line shows `—` for unavailable categories.

### 6.4 Persistence

- Per-thread: remember the last "details expanded" state in `localStorage` keyed by `threadId`.
- Global default: collapsed (the calmer UX).

### 6.5 Accessibility

- Chevron is a `<button aria-expanded="…" aria-controls="turn-N-details">`.
- Footer has `id="turn-N-details"` and `role="region" aria-label="Turn N metadata"`.
- Every `<time>` carries `datetime`.
- Touch targets ≥ 44×44 pt.

### 6.6 Worked example HTML (sketch, not normative)

```html
<article class="turn">
  <header class="turn-header">
    <img alt="Claude" src="..." />
    <span>Claude · Sonnet 4.6</span>
    <button
      aria-expanded="false"
      aria-controls="turn-42-meta"
      class="turn-meta-toggle"
    >▾</button>
  </header>
  <div class="turn-body"><!-- markdown / tools --></div>
  <footer id="turn-42-meta" class="turn-meta" hidden>
    <time datetime="2026-05-10T14:23:01Z">14:23:01</time>
    <span>(1.2 s)</span>
    <dl>
      <dt>tokens</dt>
      <dd>in 312 · out 184 · cached 1024 · reasoning —</dd>
      <dt>cost</dt>
      <dd>$0.0034</dd>
    </dl>
  </footer>
</article>
```

## Recommended for agent-shell v0.1 PoC

Build:

- Turn-header agent + model identity badge — XS.
- Expandable footer with timestamp + duration + tokens + cost — S.
- Mobile parity (same toggle works on tap; no hover-only) — XS, additional CSS only.
- `<time datetime>` everywhere — XS, lint rule encouraged.

Source data:

- Backend emits `RunStarted` / `RunFinished` events (AG-UI native) and pulls `usage` off the executor's last response.
- Frontend reads from the `useAuiState` thread store; per-turn metadata flows in as a `data-turn-metadata` part on the assistant message.

## Defer to v0.2+

- **Inspector panel** in the style of Mastra Studio / LangSmith: open per-run table for cross-turn metrics, drill into one turn. Useful when sessions become long enough that scrolling the thread for stats is slow.
- **Per-tool token attribution** ("File reads: 1.2 K") — depends on tool aggregation (B.2 in A1).
- **Reasoning tokens** — wire up when Anthropic SDK exposes the field; backend should default to `—` until then.
- **Per-session aggregate ribbon** ("Total: 8 turns · 14.2 K tokens · $0.18 · 12 s") — a single row above the composer or in the thread list.

## SKIP

- **Per-turn cost in mid-stream**: do not animate cost as tokens stream — visual noise. Update once on `RunFinished`.
- **Hover tooltip as the only metadata path** (anti-pattern; see §4).
- **Per-character delta timing** ("token 14 took 28 ms"): pure debugging, never user-facing.

## Cross-references

- VIB-45 — timestamps + duration for chat messages/turns. **§6 of this doc is the design substrate.**
- VIB-47 — mobile context-usage tap-not-hover. **§3 + §4 of this doc are the substrate.**
- `experiments/agent-shell/docs/research/group-A-chat-ui-nuances/A1-library-gaps-addendum.md` — sibling doc, A.4 execution-status badge ties into the turn-header design.
- `experiments/agent-shell/docs/research/group-A-chat-ui-nuances/A3-rich-content-rendering.md` — Topic 4 covers the *aggregate* context-usage gauge that complements per-turn footer.
- `docs/research/area-d-session-chat.md` — currency check for assistant-ui, AG-UI ActivityDelta semantics.
