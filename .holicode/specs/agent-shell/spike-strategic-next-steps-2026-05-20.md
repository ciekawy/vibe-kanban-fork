# VIB-198 — Strategic next steps synthesis

| Field | Value |
|---|---|
| Issue | VIB-198 |
| Date | 2026-05-21 |
| Scope | Single-session synthesis of VIB-186 / 187 / 189 / 190, VIB-182, VIB-194..197, HCT-2, HOL-657 / 658 / 659 / 660 / 661 / 673 / 674 / 688 / 689 / 690 |
| Constraint | No Discord re-export, no sub-dispatch, docs-only |

## 1. Today's status snapshot

### What's working now

- **The product thesis is no longer hypothetical.** The spike chain still converges on the same core cut: drop the board, keep the chat, default to session-as-unit, default to no worktree, and keep V2 as VK co-drive rather than a second product (`.holicode/specs/agent-shell/spike-oss-mvp-scope.md:19-25`, `:143-150`, `:156-173`, `:209-229`; `.holicode/specs/agent-shell/spike-vk-discord-content-synthesis.md:367-421`).
- **Four-CLI execution is effectively real.** agy normalization is in review with explicit Claude-UX parity goals (VIB-194); Codex is live and recommended `proceed-full`; OpenCode is live with a successful real smoke; the executor picker is designed and documented as session-start selection with the hardcoded `MODEL_OPTIONS` anti-pattern removed (`.holicode/specs/agent-shell/spike-codex-cli-adapter.md:7-10`, `:232-244`; `.holicode/specs/agent-shell/spike-opencode-cli-adapter.md:9-13`, `:194-204`, `:237-255`; `.holicode/specs/agent-shell/spike-executor-picker.md:3-6`, `:108-123`, `:159-181`).
- **The community signal is consistent, not noisy.** VK Discord reinforces drop-the-board, session-first, opt-in-worktree, local-first-by-default product behavior, and also validates HoliCode-style skill/orchestrator demand (`.holicode/specs/agent-shell/spike-vk-discord-content-synthesis.md:118-127`, `:136-147`, `:323-347`, `:415-422`).

### What's deferred on purpose

- **Direct Gemini API remains deferred.** Keep the CLI-first path; do not revive PR #105 (VIB-194 issue body, “Constraints”).
- **Mid-session executor switching is deferred.** Session-start picker is enough for v1; cross-executor carryover adds state complexity without blocking the next milestone (`.holicode/specs/agent-shell/spike-executor-picker.md:31-57`, `:153-158`).
- **Board parity, inline PR review, cloud/multi-user, and built-in tracker are still roadmap items, not MVP work** (`.holicode/specs/agent-shell/spike-oss-mvp-scope.md:230-243`, `:330-345`).

### What's blocked

- **Extraction is still gated by VIB-182 sign-off.** HCT-3 should not start until the user closes the PoC wrap-up gate; VIB-182 explicitly blocks extraction and HCT-2 sequencing.
- **Repo messaging and naming are still blocked by HCT-2.** Two unresolved decisions remain: public relationship to VK and whether to rename internal `agent-shell` language to `HoliChat` everywhere. HCT-2 already leans toward full rename before transplant.
- **License is still unresolved enough to block public release strategy.** HOL-689 exists precisely because this is load-bearing for the HoliChat OSS preview path; do not let HCT-3 outrun an explicit license call.

## 2. VIB-186 §11 open questions revisited

| # | Open question from VIB-186 §11 | Current answer | Status | Evidence |
|---|---|---|---|---|
| 1 | MVP scope confirmation | **Yes, with the later amendments/refinements folded in.** The original 11-12 day cut is obsolete; the real cut is now ~17-19 dev-days and still coherent. | `answerable-now` | VIB-186 base cut: `.holicode/specs/agent-shell/spike-oss-mvp-scope.md:245-258`; VIB-189 updated context: `.holicode/specs/agent-shell/spike-cline-community-deep-dive.md:451-458`; VIB-190 final budget: `.holicode/specs/agent-shell/spike-vk-discord-content-synthesis.md:385-401` |
| 2 | Codex day-one vs fast-follow | **Resolved by practice: day-one.** More than that, the old “Claude + Codex only” framing is now stale because OpenCode also has a working PoC. Present Codex as `stable` and OpenCode as `preview/experimental`, not as hidden backlog. | `resolved-by-practice` | Codex: `.holicode/specs/agent-shell/spike-codex-cli-adapter.md:7-10`, `:232-244`; OpenCode: `.holicode/specs/agent-shell/spike-opencode-cli-adapter.md:9-13`, `:194-204`, `:246-255` |
| 3 | Opt-in worktree in phase 1 or 1.1 | **Phase 1.** This was already promoted by VIB-187 and reinforced by VIB-190. Do not defer it again. | `answerable-now` | VIB-187 promotion: `.holicode/specs/agent-shell/spike-oss-mvp-scope.md:589-600`; VIB-190 refinement A: `.holicode/specs/agent-shell/spike-vk-discord-content-synthesis.md:369-376` |
| 4 | GitHub Issues passthrough toggle or always-on | **Keep it behind a toggle.** It is useful, but it is not core to the wedge and should not complicate the default solo/local flow. | `answerable-now` | VIB-186 D1 and V1 scope: `.holicode/specs/agent-shell/spike-oss-mvp-scope.md:143-150`, `:225-229` |
| 5 | Brand sequencing: ship as `holichat` or rename later | **Commit now.** HCT-2 should choose `HoliChat` everywhere public and use HCT-3 to remove `agent-shell` from env vars, package names, and copy. Pre-launch is the cheapest rename point. | `still-blocking-user-decision` | HCT-2 decision framing: issue `HCT-2`; rename options explicitly favor full rename |
| 6 | Show HN timing | **Do not wait for V2 polish.** Ship after HCT-3 plus license/messaging/migration docs are ready; V1-only is a coherent launch if the README is honest about V2 coexistence. | `still-blocking-user-decision` | VIB-186 OQ; HOL-658 AC includes announcement-plan dependency; VIB-190 says opportunity window is active now: `.holicode/specs/agent-shell/spike-vk-discord-content-synthesis.md:236-239`, `:315-316` |
| 7 | `holichat-mcp` packaging | **Keep it in the same repo for Phase 1.** Splitting it now would slow the preview path and weaken the “chat surface + agent-callable surface” story. | `answerable-now` | VIB-186 locked Phase-1 MCP into the MVP: `.holicode/specs/agent-shell/spike-oss-mvp-scope.md:51-56`, `:223-229`; HOL-658 depends on it as part of preview packaging |
| 8 | Relationship to VK community-maintained line | **Keep coexistence capability, but change the public language.** Product reality should remain “one product, two modes”; public positioning should not imply HoliChat is the blessed successor or the superior parent. | `answerable-now` | VIB-186 framing: `.holicode/specs/agent-shell/spike-oss-mvp-scope.md:291-300`, `:426`; VIB-190 reframe: `.holicode/specs/agent-shell/spike-vk-discord-content-synthesis.md:283`, `:466-476` |

### Net result

**Five of the eight questions are effectively decided already.** The only user decisions that still truly block HCT-3 are:

1. **Approve extraction now or keep VIB-182 open longer**
2. **Lock HCT-2 messaging and naming**
3. **Choose launch timing relative to HCT-3**

## 3. HOL-673 / HOL-674 / HOL-689 / HOL-690 impact analysis

### HOL-673 — Claude Managed Agents

**Implication:** treat Managed Agents as a future runtime option, not as a reason to pause HoliChat.

- The issue body asks whether Managed Agents replace runtime/memory/tool wiring layers, but nothing in the local record suggests they replace HoliChat's current wedge: chat UX, multi-executor support, session import/replay, mobile/browser operation, or HoliCode's spec/review/contract stack.
- The correct response is **hybrid, not adopt-now**: keep HoliCode's meta-layer and HoliChat's surface; later allow Anthropic-managed runtime as one backend among others.
- Product consequence: **do not re-scope HCT-3 around Managed Agents.** At most, keep the executor/runtime interface clean so Anthropic can become one backend later.

Evidence: issue `HOL-673`; vendor-agnostic canon in `HOL-659`; executor-agnostic direction in `.holicode/specs/agent-shell/spike-executor-picker.md:24-27`, `:176-181`.

### HOL-674 — VK power-users replicating HoliCode patterns

**Implication:** this is the strongest strategic signal in the whole corpus.

- VIB-190 is explicit: SHAH, HearmemanAI, and mickmister are independently rebuilding declarative config, skill orchestration, hooks, and review loops on top of VK (`.holicode/specs/agent-shell/spike-vk-discord-content-synthesis.md:323-331`).
- That means HoliCode should position itself as **the meta-layer above agent runtimes**, not as “yet another coding agent.”
- Product consequence: HCT-11 and HOL-658 should headline “native HoliCode workflow support” as a differentiator. This is not a feature garnish; it is the moat.

Evidence: issue `HOL-674`; `.holicode/specs/agent-shell/spike-vk-discord-content-synthesis.md:323-347`; `HOL-659`.

### HOL-689 — FSL/BSL licensing

**Implication:** licensing is not paperwork anymore; it is a product-shape decision.

- The issue body correctly ties licensing to HOL-658 and HOL-659. If HoliChat is the first public preview, then the chosen license defines whether the preview is a community wedge, a source-available teaser, or a permissive base with protected commercial layers.
- My recommendation is **do not let HCT-3 happen without a temporary explicit preview license call**. “TBD” was acceptable for scaffold creation; it is not acceptable for transplant-ready public positioning.
- Product consequence: pick one of two lanes before extraction starts:
  - **Apache-2.0 preview** if the goal is fastest adoption and forkability.
  - **Protected source-available preview** if the goal is to test a future commercial boundary early.

Evidence: issue `HOL-689`; HOL-658 dependency on README/LICENSE; HOL-659 warnings against sloppy positioning.

### HOL-690 — CLI subscription + token-stream proxy orchestration

**Implication:** important, but not MVP-blocking.

- The issue body asks whether a LiteLLM-style proxy can front subscription-backed CLI sessions and still preserve token/thinking streams. That matters for cost, reasoning display, and future control-plane design.
- But the current milestone already proves there is value without solving that proxy layer first: Claude, agy, Codex, and OpenCode can all be driven today via their native CLIs with structurally similar UX.
- Product consequence: **do not block extraction or HCT-3 on proxy orchestration.** File a follow-up after HCT-3 that specifically validates “CLI subscription capture + stream forwarding” against the now-working multi-executor shell.

Evidence: issue `HOL-690`; Codex CLI and OpenCode CLI viability in `.holicode/specs/agent-shell/spike-codex-cli-adapter.md:51-79`, `:117-137`; `.holicode/specs/agent-shell/spike-opencode-cli-adapter.md:76-125`.

## 4. Cross-cutting decisions matrix

Ordered by what blocks HCT-3 first.

| Priority | Decision | Recommendation | Why |
|---|---|---|---|
| 1 | **VIB-182 sign-off gate** | **Close it once one more explicit user dogfood pass is done.** Do not invent more PoC work. | Extraction is the real bottleneck now, not feature absence. VIB-182 explicitly blocks HCT-3. |
| 2 | **HCT-2 public stance toward VK** | **Use “independent product with provenance,” not “blessed successor,” and keep VK-codrive as a supported mode.** | VIB-190 says the hierarchy language should be softened, but coexistence remains strategically valuable (`.holicode/specs/agent-shell/spike-vk-discord-content-synthesis.md:466-476`). |
| 3 | **HCT-2 naming** | **Rename `agent-shell` to `HoliChat` everywhere public in HCT-3.** | Pre-launch rename is cheap; split-brain naming is not. |
| 4 | **Preview license** | **Make an explicit call before HCT-3 starts.** My bias: Apache-2.0 preview unless the user already knows they want source-available protection. | HOL-689 exists because this choice changes the business model path. |
| 5 | **Executor launch set** | **Launch with Claude + Codex as stable, OpenCode as preview, agy as supported but not the headline.** | That matches both the strategic hedge argument and the real milestone state. |
| 6 | **OpenAI-compatible local endpoint** | **Keep it in MVP.** | VIB-189 and VIB-190 both strengthen this, even though the newest milestone moved OpenCode ahead of schedule. |
| 7 | **Cost surface** | **Treat per-task ceiling + spend breakdown as mandatory fast-follow, not roadmap dust.** | Cost/quota anxiety is category-level top-3 concern (`.holicode/specs/agent-shell/spike-vk-discord-content-synthesis.md:349-361`). |
| 8 | **Show HN timing** | **Launch after extraction + messaging + license, without waiting for V2 polish.** | The migration window is active now; V2 polish is leverage, not a prerequisite. |

## 5. Recommended next-step issues to file

Do **not** file these from this session. These are the next clean issue cuts.

1. **[HCT] Preview-license decision for HoliChat OSS launch**  
   Scope: convert HOL-689 into one explicit repo-license decision for the first public transplant.
2. **[HCT] HoliChat rename sweep during HCT-3 transplant**  
   Scope: remove remaining `agent-shell` naming from env vars, package names, docs, and UI copy.
3. **[HCT] Executor quality tiers in picker and docs**  
   Scope: stable / experimental / community labeling per VIB-190 Refinement B.
4. **[HCT] Cost guardrails v1.1 — per-task ceiling + per-executor spend header**  
   Scope: implement the refined HOL-661/VIB-190 cost surface.
5. **[HCT] OpenAI-compatible local endpoint adapter**  
   Scope: the VIB-189 Amendment 5 lane that still matters even after OpenCode landed.
6. **[HCT] VK-codrive compatibility check against one active community fork**  
   Scope: the post-MVP HCT-7c validation called out by VIB-190.
7. **[HOL] Managed runtime adapter strategy after HCT-3**  
   Scope: turn HOL-673 into a concrete “hybrid runtime interface” design task, not open-ended research.
8. **[HOL] HoliCode meta-layer positioning proof page**  
   Scope: product page / README section built directly from the HOL-674 signal: workflows, skills, reviews, orchestration.

## 6. Recommended updates to existing issues

### Vibe Kanban fork tracker

- **VIB-182**: add a comment that the blocker is no longer missing executor breadth; the remaining gate is user sign-off plus the explicit extraction handoff.
- **VIB-194**: mark the “UX equivalence across executors” goal as part of the now-proven four-CLI milestone narrative.
- **VIB-195**: note that Codex is no longer just a hedge thesis; it is live and should feed the HCT-3 launch set.
- **VIB-196**: update from “good-first-issue / in progress” framing to “preview-capable executor landed, follow-ups remain.”
- **VIB-197**: note that the session-start picker decision is the correct v1 cut; keep mid-session switch explicitly deferred.
- **VIB-186 / VIB-187 / VIB-189 / VIB-190**: add a consolidating comment that VIB-198 supersedes their open-question state for OQs #1, #2, #3, #4, #7, and #8.

### HoliChat / HoliCode tracker

- **HCT-2**: record the recommended choices now: “independent product with provenance” and “rename to HoliChat everywhere.”
- **HOL-658**: update acceptance criteria to reflect the current launch set: Claude + Codex stable, OpenCode preview, plus explicit license dependency.
- **HOL-659**: add a note that VIB-198 resolved the local-first drift by restating HoliCode as vendor-agnostic/cloud-friendly while still allowing HoliChat to be local-default.
- **HOL-661**: narrow the next implementation step to “per-task ceiling + per-executor spend breakdown,” not an abstract cost-management epic.
- **HOL-689**: escalate priority if needed; this is now a pre-launch blocker, not optional research.
- **HOL-690**: keep in review / research mode; do not let it block HCT-3.

## Contradictions / superseded assumptions

1. **OpenCode staging changed.** VIB-186/VIB-187 treated OpenCode as a later or community-seeded adapter; VIB-196 now shows a working PoC with real smoke. Treat the older staging as superseded by implementation, not as a live decision conflict.
2. **Public “friendly downstream” wording is too strong.** VIB-186's product reality of “one product, two modes” still holds, but VIB-190 correctly says the public wording should avoid implying HoliChat is the blessed successor or parent over VK forks.

## Bottom line

**The next move is not another spike. It is extraction.** The strategic questions are sufficiently answered. The remaining work is a narrow decision package for the user:

1. **Approve VIB-182 closure and begin HCT-3**
2. **Approve HCT-2 messaging/naming recommendations**
3. **Choose the preview license lane before the transplant starts**

Everything else is implementation sequencing, not product ambiguity.
