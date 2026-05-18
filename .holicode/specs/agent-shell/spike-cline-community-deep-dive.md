# VIB-189 Spike — Cline Discord community deep-dive (parity with VIB-187)

| Field | Value |
|---|---|
| Issue | VIB-189 |
| Parent | VIB-98 |
| Related | VIB-186 (MVP cut), VIB-187 (VK community validation), VIB-188 (DCE export recipe) |
| Phase | Validation spike (docs only) |
| Status | spike-complete; awaiting orchestrator review |
| Branch | `vk/6d52-vib-189-cline-di` (PR target: `feature/agent-shell-poc`) |
| Time-box | 2-3 h (actual ~2 h) |
| Guild | `1275535550845292637` (Cline) |
| Windsurf bonus | Triage only; full export skipped to preserve budget |
| Today's date | 2026-05-18 |

---

## 1. TL;DR

**The biggest finding is a context shift that VIB-186/VIB-187 missed:** Cline has shipped its own kanban-orchestration product — [`cline/kanban`](https://github.com/cline/kanban) — first general-available v0.1.x mid-March 2026, currently at v0.1.68. This **directly occupies VK's vacated slot** and competes with HoliChat V1's adjacent positioning.

Cline Kanban is **board-first** (HoliChat V1 is chat-first), worktree-per-task (HoliChat V1 = opt-in), node/web-UI-only (`pnpx kanban` → `127.0.0.1:3484/<repo>`), and supports Claude Code + Codex + Cline-core + OpenCode + Droid out of the box. The founder (Saoud Rizwan) personally dogfoods it daily; a community fork ([`dankhole/quarterdeck`](https://github.com/dankhole/quarterdeck)) already exists, **80% rewritten** as a security-hardened local-first variant. The kanban product is **buggy, popular, and unmistakably the new entrant in this category**.

**Bottom line:** VIB-186 holds with 5 new amendments (5-9) layered on top of VIB-187's 1-4. None expand the dev-day budget by more than ~3 days. **HoliChat must clearly differentiate from Cline Kanban**: the differentiator is the chat-first surface + the local-first / your-providers / no-OAuth-cloud stance — not feature-parity with Cline's board.

**Cohort-specific findings:**
- **Individual/local cohort** (dominant in Cline community): OpenAI-compatible local-endpoint adapter (Ollama / vLLM / llama.cpp) is the single highest-frequency executor signal — promotes to V1 MVP.
- **Cloud/remote cohort** (real but minority): browser-OAuth-only login flow breaks remote access; env-var-based auth + Cloudflare/Tailscale compatibility matter from day one.
- **Both cohorts**: per-task cost ceilings, mobile composer + draft-save-on-disconnect, plan-review with topical comments, memory-bank-style persistent context.

---

## 2. Channel triage

Cline guild has 14 visible channels + 200+ archived/active forum threads. Triage and export decisions below.

### What got exported

| Channel | ID | Type | Why | Action | Messages |
|---|---|---|---|---|---|
| `Community / kanban` | `1482567597747605756` | Forum | **User-flagged HIGH signal**; the kanban-product feedback channel | Full export incl. 6 threads | 517 parent + 35 thread msgs |
| `Community / roo-migration` | `1496204921647927428` | Channel | **Migration cohort** — direct parity with VIB-187 migration signal, but from Roo, not VK | Full export (post-Apr-21 window) | 48 |
| `Community / general` | `1275535550845292640` | Channel | Sentiment + daily noise post-Bloop window | Export `--since 2026-04-10`, no threads (200+ would blow budget) | 536 |
| `Community / contributors` | `1321367716820422657` | Channel | Dev-community signals (forks, PRs, MCP work) | Export `--since 2026-03-01` | 33 |
| `Community / beta` | `1499461882183024831` | Forum | SDK-beta recruitment thread (response volume itself = signal) | Full export incl. 1 thread | 509 + 10 |

### What didn't get exported (and why)

| Channel | Status | Reason |
|---|---|---|
| `Support / ai-models` | 403 forbidden | Role-gated for the orchestrator token. Channel would have given high-quality executor-pain signal. |
| `Support / support-tickets` | 403 forbidden | Role-gated. Likely the parity channel to VK `#bugs`. |
| `Support / support-live-chat` | 403 forbidden | Role-gated. |
| `Support / support-guide` | Skipped | Reference docs, low new-signal. |
| `Staff / *` | Skipped | Restricted. |
| `Community / vip` | Skipped | Restricted. |
| `Community / showcase`, `share`, `introductions` | Skipped | Low-signal channels for this question. |
| `Community / general` archived threads (200+) | Skipped | Time-budget; threads are mostly seasonal one-shot Q&A. |

**Forbidden events**: 3 consecutive `403 forbidden` errors (ai-models → support-tickets → support-live-chat). Not an IP-block class failure (those would be 429 or worse) — these are role-gating. Proceeded to remaining channels per the partial-failure protocol.

**Raw exports**: `.holicode/data/cline-discord-export/` (gitignored via `.holicode/data/*-discord-export*/` glob added in this spike).

### Categorisation

| Category | Channels found | Notes |
|---|---|---|
| Bug/issue (VK `#bugs` parity) | `Support / support-tickets` | Forbidden. Adjacent signal in `kanban` parent + general. |
| Feature/wishlist | `kanban` parent, `contributors` | High signal here. |
| Usage/tutorial | `support-guide`, `general` | Reference-heavy. |
| Off-topic / skip | `share`, `showcase`, `vip`, voice | Skipped. |
| **The "kanban" channel** | `Community / kanban` | **Exported. This is the user-flagged one.** |
| Local vs cloud | `roo-migration` + signal inside `kanban` parent + `general` | Both cohorts present. |

---

## 3. Per-source findings

All findings cite the originating message with `<author>` and 1-line quote, per Discord ToS. **Cohort tags**: `[ind/local]`, `[cloud/remote]`, `[both]`. **Type tags**: `[feature]`, `[bug]`, `[sentiment]`, `[strategic]`.

### 3.1 Big context shift — Cline launched their own kanban product

1. **`saoudrizwan` in #kanban (2026-03-15):** *"Thank you so much Joseph! That's the idea with kanban - multi-agent orchestration but in a way where you're in the loop and can jump in to work with each agent as needed, or let 'em rip by enabling auto-commit so all you're doing is making tickets."* — **[strategic][both]** Cline Kanban's founder describes the kanban surface as multi-agent orchestration with human-in-the-loop. Direct competitive overlap with VK's vacated slot.

2. **`saoudrizwan` in #kanban (2026-03-15):** *"i've been using kanban to dogfood kanban all week, there's no going back to using vscode/terminals for me"* — **[strategic][both]** Founder personally champions the chat-pane-as-shell pattern, validating HoliChat's underlying premise but from a board-first angle.

3. **`saoudrizwan` in #roo-migration (2026-04-21):** *"Cline Kanban is a different kind of product for people wanting more parallelization, but we are not abandoning our extensions anytime soon!"* — **[strategic][both]** Cline explicitly multi-surface: VS Code extension + standalone Kanban + CLI/SDK. Mirrors VIB-186's "one product, two modes" pattern but with three surfaces.

4. **`djstores` in #kanban (2026-03-28):** *"Been using Cline Kanban at work today 👀 killer is the word for it ... I've used other worktree agent orchestrators like e.g. Conductor, but... wow"* — **[sentiment][ind/local]** Enthusiastic adoption signal — Cline Kanban is being directly compared against Conductor (cited as competitor in VIB-186 §3.4).

5. **`sassyfatcat` in #general (2026-04-22):** *"kanban really is life changing"* — **[sentiment][ind/local]** Reaction-level enthusiasm, mirrored by 6+ similar messages.

6. **`energeticlemon` in #contributors (2026-04-23) → `dankhole/quarterdeck` (2026-04-29 announcement):** *"my fork of kanban ... focused on local-first operation, reducing the app-owned network surface ... 80% rewritten ... removed the Cline SDK/account/telemetry/model-catalog pieces ... app-owned outbound traffic should now be limited to local runtime sockets, git remotes, and an optional ... helper LLM"* — **[strategic][ind/local]** **MAJOR finding.** Mirrors `domjancik/vibe-kanban-starter` from VIB-187. The Cline-Kanban-spawning-a-local-first-fork pattern matches the VK-spawning-a-self-host-starter pattern. The pattern is **stable**: when an OSS agent-orchestrator has cloud coupling, the community forks to localize it within ~6 weeks.

7. **`hairy_butcher` in #kanban (2026-04-14):** *"I am abandoning this effort. The premise is huge, but the code is improperly designed. Support is extremely low. This discord is practically dead, maybe a dev shows up this week, maybe not. ... Good luck."* — **[sentiment][both]** Counter-signal: a vocal subset is dissatisfied with stability AND community responsiveness. **HoliChat opportunity: the disaffected Cline Kanban audience.**

8. **`ahmad_bilal` in #kanban (2026-04-29):** *"is kanban already/going to be a standalone software like Windsurf?"* — **[strategic][both]** User asks if it's IDE-bundled vs standalone. Confirms Cline Kanban's positioning ambiguity in the audience's mind.

### 3.2 Bug signals from Cline Kanban (parity with VK pain points)

9. **`code6_` in #kanban thread "Crash..." (2026-03-28):** *"❯ pnpx kanban → ... FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory ... kanban is almost certainly scanning your whole repo"* — **[bug][both]** OOM on indexing untracked files. Direct parity with VK #2300 ("UI is noise, file-handling is bug-prone").

10. **`cerq` in #kanban (2026-04-24):** *"is there a way to make the agents use their worktrees? none of them seem to want to do it and just edit in the main directory."* — **[bug][both]** Cline-Kanban's worktree-per-task is half-implemented; agents bypass them. Direct parallel to VK #3406's destructive worktree pattern — same class of footgun.

11. **`exuberant_kitten_78101` in #kanban (2026-03-30):** *"Okay, I spent over $1k this morning and switched over to my Claude Code subscription. ... if some cards were started in cline, they stay in Cline and if I interact with a card that is running in Cline instead of Claude Code, the Kanban agent switches to Cline as well"* — **[bug][both]** Cost-runaway flinch + executor-state confusion. Cline Kanban's settings-vs-card-executor mismatch produces lost-money pain.

12. **`mockneck` in #general (2026-04-17):** *"One of my devs just racked up a $505 task using this somehow. Is there a per task cap we can set to avoid things like this? He was using GCP Vertex ... It seemingly iterated the same three files ad nauseum"* — **[bug][both]** **Runaway-cost flinch is real, urgent, and unresolved.** Per-task cost ceilings are an unmet demand.

13. **`schrepfler` in #kanban (2026-04-14):** *"do kanban tasks that span from a single commit do a rebase if one task finishes before the other? ... as when they touch same files I see conflicts which then need to be fixed"* — **[bug][both]** Concurrency / merge-conflict story is unresolved in Cline Kanban. Directly parallels VK self-hosted instability.

14. **`triinode` in #kanban (2026-05-10) → `cline/kanban#484`:** *"openai-compatible nor openaicompatible work both result in `unknown or disabled provider` ... Now it's still not saving the timeout"* — **[bug][ind/local]** Custom-provider configuration UX is broken across version 1.67 → 1.68. Local-LLM users repeatedly hit this.

15. **`aetters` in #kanban (2026-04-24):** *"After a crash or restart, I lose all task history and can't resume."* — **[bug][both]** Session-state persistence broken — direct parallel to VK #3406 and Claude Code #46444.

16. **`exuberant_kitten_78101` in #kanban (2026-03-31):** *"Refreshing the browser gets this up and running for me when it happens. The kanban agent is great for moving tasks around and changing them up, and yours doesn't work."* — **[bug][ind/local]** Workaround pattern (refresh-to-recover) is normalized in the community.

### 3.3 Individual / local cohort feature signals

17. **`paglia6860` in #kanban (2026-03-27):** *"I'm trying 'openai' but it doesn't work with my openai compatible endpoint"* + `albertogilramos` (2026-05-08): *"I'm able to run Cline with local vLLM via OpenAI Compatible API, but not with Kanban"* + `decepqikons` (2026-04-16): *"Open models ... Qwen-3.5, Gemma-4, NVIDIA-NEMOTRON, GPT-OSS ... running ROCM 7 versions of Llama.cpp under debian running on a Strix Halo. Do these open models work with the Kanban components of Cline? Llama.cpp?"* — **[feature][ind/local]** **OpenAI-compatible local-endpoint support is the single highest-frequency executor request.** Spans Ollama, vLLM, llama.cpp, LM Studio, KoboldCpp, custom vLLM-on-DGX. Multiple users report it works in `cline-cli` and `vscode-extension` but breaks in Cline Kanban — UX bug, not protocol gap.

18. **`drakonkat` in #general (2026-05-07):** *"There is any plan to direct support ollama cloud as native provider like minimax or other?"* — **[feature][ind/local]** Ollama-cloud as a hosted-local-model option. Adjacent category.

19. **`webmasternikos` in #general (2026-04-18):** *"On a single M5 Max 128GB, what would be the best coding model currently? And how would it compare to Opus 4.7 or codex 5.4, would it be like 70-80% as good?"* — **[sentiment][ind/local]** Confirms a hardware-rich solo-dev cohort that explicitly wants to NOT pay frontier-model fees.

20. **`yenenden` in #beta (2026-04-30):** *"ready to help test. Mostly going to use ~30B local LLMs"* — **[feature][ind/local]** Local-LLM workflows are mainstream enough to be the default beta-tester premise.

21. **`chisleu8359` in #general (2026-04-23):** *"1. If you ignore costs, Opus is better than Sonnet for sure. ... 2. generally speaking kimi k2.6 or GLM 5.1 would be my top picks. Personally, I would go with GLM 5.1"* — **[sentiment][ind/local]** Non-frontier-model adoption (GLM 5.1, Kimi K2.6) at the community-power-user level.

22. **`vanityman` in #beta (2026-04-30):** *"I've got local models on my server via tailscale, z.ai APIs, Cline credits, Openrouter credits etc to test it out with"* — **[feature][both]** **Tailscale-fronted local models** as a deployment pattern. Cloud/remote-via-Tailscale ≈ ind/local in spirit.

23. **`schrepfler` in #general (2026-05-13):** *"for people that work with both cline and claude (either cli or kanban), I miss cline's memory bank approach with claude, has anyone made something that will make claude behave in the same manner?"* — **[feature][both]** **Memory-bank / `.clinerules` is loved.** Persistent-context-across-sessions UX is a Cline strength. Direct alignment opportunity for HoliCode skills.

24. **`shomis` in #contributors (2026-04-03):** *"I built ckpt. It watches in the background and auto-snapshots every step your agent takes. Something breaks? `ckpt restore 3`. Instant. Zero tokens. ... Not a new version control, just a thin layer on top of git. Works with Cursor, Kiro, Claude Code, Codex, Aider"* — **[feature][both]** Community-built **agent-checkpoint tool**. Demand for instant rollback without re-burning tokens — direct evidence for "Ctrl-Z for agents" as a category-level gap.

### 3.4 Cloud / remote cohort feature signals

25. **`exuberant_kitten_78101` in #kanban (2026-03-30):** *"Would love to have some kind of cline login other than browser redirect. I'm running this remotely so auth just hangs and I'm forced to just use anthropic api keys instead of the cline api system."* + `kamileon_39601` (2026-03-31): *"hosting my Kanban on an oracle VPS ... Signing in doesn't work, so I'd like to try to 'set CLINE_API_KEY before starting a native Cline task' but it appears that ... doesn't set it and I still get declined"* — **[bug][cloud/remote]** **Browser-OAuth-only login flow is the chronic cloud-remote pain.** HoliChat should ship env-var-based auth (`HOLICHAT_API_KEY`) from day one.

26. **`selenium42` in #kanban (2026-05-04):** *"has anyone figured out how to do linear oauth when accessing kanban from another computer? keeps forcing 127.0.0.1 (instead of the proper private IP) into the URL which fails"* — **[bug][cloud/remote]** Adjacent OAuth-redirect-broken-on-different-host issue. Same root cause.

27. **`coderberry` in #kanban (2026-05-04) → `cline/kanban#426`:** *"trying to get the cloudflare tunnel working but it seems there's an issue with connecting"* — **[bug][cloud/remote]** Cloudflare Tunnel deployment pattern is being tried; HoliChat should support it cleanly without 127.0.0.1 redirects.

28. **`exuberant_kitten_78101` in #kanban (2026-03-30):** *"my web server disconnects from time to time. It's running through cloudflared/zero trust, and on crappy home lab hardware, but when it disconnects, the text I typed in the chat box gets wiped out. Anyway that could be saved/draft mode or something so that when I reconnects to the web server I don't have to start my prompt over?"* — **[feature][both]** **Composer-draft persistence on disconnect.** Mobile + cloud-remote pain.

29. **`stiv1137` in #contributors (2026-05-14):** *"I built a Proof of Concept to control an AI coding session remotely via a Telegram bot. ... leave your IDE running, go to the gym or commute, and still review code, approve changes, and send prompts directly from Telegram. ... I'd love to port this feature directly to Cline"* + `cline/cline#10756` — **[feature][both]** **Direct external validation of HoliChat's "browser + mobile, your machine" V1 value-prop.** A Cline community contributor built a working Telegram-bot prototype because the use-case is real.

30. **`exuberant_kitten_78101` in #kanban (2026-04-21):** *"Love the new mobile web design. I'm having a recent issue with not being able to read the Claude code term frame, though."* — **[feature/bug][both]** Cline Kanban is investing in mobile rendering. HoliChat must compete here.

31. **`bobcatpony` in #roo-migration (2026-04-23):** *"I was really hoping Roo would expand it's Task Sync functionality to sync both ways so you could carry conversations across devices. ... Maybe that's something that could be forked. You could imagine using a private GitHub repo to cloud sync all your tasks."* — **[feature][cloud/remote]** **Cross-device session sync** as a wished-for migration feature. Direct match to HoliChat's chat-pane-as-PWA premise.

### 3.5 Plan / Act mode + memory bank + MCP signals

32. **`trphantom` in #contributors (2026-04-30):** *"ex user of google antigravity, looking at new solutions ... main feature that drew me to antigravity was basically the possibility to do 'code reviews' of the implementation plan ... I've been working on a vscode extension to do basically that, and ... an MCP server ... when the user adds a comment through the vscode extension, the extension creates a code review json artifacts. The MCP server is then responsible for fetching the content"* — **[feature][both]** **Plan-review with topical comments as an MCP surface.** Built-in-flight by community. Matches HoliCode's review-loop skills. Direct alignment opportunity.

33. **`runtimeracer` in #roo-migration (2026-04-21):** *"what I really love about Roo, are the customizable 'Modes' ... aside from Plan and Act, there can be more specialized modes defined, and individually assigned a Provider. ... I can assign specific providers and models per Agent - Something I cannot do with Cline Subagents."* + `piotrsikora` (2026-04-23): *"Orchestrator is killer feature! This is why I always uses RooCode instead of Cline... and always when I show it for my friends and employee were impressed"* — **[feature][both]** **Per-mode-provider assignment + Orchestrator sub-task flow** is the dominant Roo migration ask. Cline will catch up; HoliChat should leave this to roadmap (over-built for V1 MVP) but not pretend it doesn't exist.

34. **`notreal3553` in #roo-migration (2026-04-23):** *"How do I selectively enable available MCP tools? One of my servers has hundreds of tools available and I only want a couple tools actually enabled. ... I'm looking to outright disable 90% of them completely so they aren't putting 90k tokens into my context."* — **[feature][both]** **Per-server tool-selection UX.** Important for `holichat-mcp` Phase 1 — must not flood context with the full server tool surface.

35. **`djstores` in #kanban (2026-03-28):** *"How does Vibe Kanban manage dependencies between tasks? (like Cline Kanban does) Or does it not?!"* — **[feature][both]** Confirms VK ↔ Cline Kanban comparison happens organically. Task-DAG is Cline Kanban's strongest differentiator; HoliChat avoids competing on this surface and lists it as roadmap.

### 3.6 Cline strategic direction (the SDK / CLI pivot)

36. **`reneeh6029` in #roo-migration (2026-05-13):** *"We launched the updated SDK/CLI today and the extensions are still in progress: https://cline.bot/blog/introducing-cline-sdk-the-upgraded-agent-runtime"* — **[strategic][both]** Cline is pivoting to **CLI/SDK as the runtime substrate**, with VS Code extension + Cline Kanban + future surfaces sitting on top. **Direct architectural validation of HoliChat's plug-the-executor stance.** Cline is rebuilding the substrate. HoliChat ships the chat-surface on top.

37. **Beta channel response volume (2026-04-30):** ~500 messages of "I'm in" in <2 hours — **[sentiment][both]** SDK/CLI beta recruitment got massive demand. Confirms category-wide CLI-first momentum (ccmanager, AionUi, AgentManager, CAO all benefit from this same wave).

38. **`gandazgul` in #beta (2026-04-30):** *"I'm intrigued by the rewrite because I think it could be a good foundation. Will the Cline SDK be available to build other custom harnesses?"* — **[feature][both]** Demand for **third-party UIs on top of Cline SDK**. HoliChat could theoretically be one — but it would couple HoliChat's destiny to Cline's, which is *not* the V1 stance.

### 3.7 Multi-project + multi-window signals

39. **`coderberry` in #kanban (2026-05-01):** *"I want to run multiple projects at the same time and it's difficult for me to switch back and forth between projects when I'm in the kanban view because I have to click the back arrow. This forces me to have 3 tabs open with each project there. If possible, I'd love to easily be able to switch and even have a single section of the app show the currently running tasks across all projects"* — **[feature][both]** **Multi-project dashboard** as a feature ask. Cline Kanban lacks it; HoliChat V1 also lacks it (`session = unit`). Map to roadmap rather than V1.

40. **`saoudrizwan` in #kanban (2026-03-30):** *"team sharing on the roadmap"* + `code6_`: *"I don't want to share my tasks with my teammates, so hopefully that stays optional"* + `saoudrizwan`: *"Same here so don't worry it will absolutely be optional"* — **[feature][cloud/remote]** Multi-user sharing is roadmap'd by Cline but with **opt-in stance**. HoliChat aligns: V1 solo, V2 team-coexist.

### 3.8 Quality-of-life findings worth keeping

41. **`eadam.` in #kanban (2026-04-12):** *"would be great to incorporate the browser's back navigation. ... I've got one of those logitech mx master 3s that has the back button built in to the mouse"* — **[feature][both]** Browser-back-button as in-app navigation. HoliChat session-URL-routing (VIB-118) already supports this; flag as marketing point.

42. **`tpsouza.` in #general (2026-05-15):** *"HI guys. Can I use a Jira board for Cline as a 'Kanban source'?"* — **[feature][both]** External-board passthrough (Jira) signal. Matches GitHub Issues passthrough in VIB-186 D1, extends to multi-tracker. Roadmap.

43. **`prathamdby` in #kanban (2026-05-14):** *"I really love the product! Any chance of Cursor's agent CLI being on the development timeline?"* — **[feature][ind/local]** Cursor Agent CLI as additional executor request. Bolsters the "many executors, pluggable interface" path.

44. **`prathamdby` in #kanban (2026-05-14):** *"where can I write a worktree setup script? Like something that auto-runs whenever a worktree is created. It's annoying to constantly be running install commands in each ticket"* — **[feature][both]** **Per-worktree setup hook.** Direct UX pain. Validates opt-in-worktree-with-setup-hook in HoliChat V1's fast-follow.

45. **`chisleu8359` in #general (2026-04-28) → `cline/cline#10446`:** *"10-minute hard timeout - Our terraform, ansible, benchmarks, stress tests, and large compiles regularly exceed this. Mid-execution kills = lost work."* — **[bug][both]** Cline 3.80's terminal-mode change broke long-running tasks. **Cross-product cautionary**: arbitrary per-command timeouts are a known footgun pattern. HoliChat should not default to one.

46. **`shai2go6117` in #general (2026-04-12):** *"what is your average API cost / month using LLMs when coding?"* — **[sentiment][both]** Recurring cost-awareness theme. Validates per-task-ceiling + spend-dashboard signal.

47. **`leathanl` in #general (2026-04-26):** Cline 3.80 changelog notes: *"Add dedicated 'Quota Exceeded' error message in the chat error UI when Cline account spend caps are hit ... Fix OOM crashes during long conversations by setting --max-old-space-size=8192"* — **[strategic][both]** Cline shipped quota-exceeded UX as a 3.80 feature. **Confirms category-level priority** of in-chat quota/cost surfaces — HoliChat must match within reason.

48. **`abderrezak_lz` in #general (2026-05-05):** *"I found it in kilo code plugin"* + community pattern of pulling settings/configs from Kilo / Roo / Cline / OpenCode forks — **[strategic][both]** The fork-ecosystem is **deep**. Settings, configs, custom modes, MCP-tool sets transfer between products. HoliChat's import story should think about *settings* portability, not just session history.

**Total findings: 48 distinct, all timestamped, all cited from the exports.**

---

## 4. Validation matrix (the 8 VIB-187 questions, run on Cline signal)

For each question: validation verdict (same legend as VIB-187), cohort breakdown, action.

| # | Question | Verdict | Cohort | Action |
|---|---|---|---|---|
| 1 | V1 (~11-12 dev-days) — right scope? | **Extends** | both | V1 scope still right; Cline Kanban occupies the board-first slot, so HoliChat's chat-first MVP cut **stays the same size** but the differentiator gets sharper. See Amendment 9. |
| 2 | V2 (coexist) — clean break or coexist? | **Extends — split is sharper here** | individual/local dominates; cloud/remote minority | Roo-migration cohort wants clean break (Roo→Cline). VK-migration cohort (VIB-187) is half clean-break, half coexist. The clean-break framing fits V1; coexist (V2 / VK-codrive) addresses the other half. |
| 3 | Drop-the-board — validated? | **Mixed → still validated for V1 differentiation** | both | Cline Kanban IS the board. Building one would duplicate. The smart cut: HoliChat = chat-first; promise *task-DAG view* as roadmap so the "but Cline Kanban does this" objection has an answer. |
| 4 | Worktree opt-in vs auto | **Strongly validates** | both | Cline Kanban's worktree-per-task is half-broken (#10 cerq, #11 kitten's executor-mismatch, #44 prathamdby's setup-script ask). Confirms VIB-187 Amendment 3 (promote opt-in worktree to V1). **Add**: per-worktree setup-hook on roadmap. |
| 5 | Multi-executor day-one | **Strongly extends** | individual/local dominates | OpenAI-compatible local-endpoint adapter is the single highest-frequency executor request in Cline. **Promote to V1 MVP** (Amendment 5). Codex still day-one per VIB-187 Amendment 2. OpenCode stays good-first-issue. |
| 6 | Issue-first vs session-first | **Validates session-first** | both | Cline Kanban's "Kanban Agent" (the chat-pane that GENERATES the board) is the celebrated workflow. Even in a board-first product, chat-first is the entry point. HoliChat V1's session-first stance is right; the *session → tasks-list-export* path is a roadmap item (matches HoliCode skill set). |
| 7 | MCP — namespace concerns? | **Extends** | both | (a) Selective per-server tool enabling (#34) is unmet UX. (b) Plan-review-MCP pattern (#32) is being community-built. (c) Cline community would love a Cline-Kanban-MCP for cross-session orchestration. Holichat-mcp Phase 1 covers (c); add **per-server tool-filter UX** as V1 fast-follow. |
| 8 | Migration path — flinch triggers | **Validates and adds** | both | Cline adds 4 distinct flinches to the VIB-187 list: **(i) browser-OAuth-only login for remote/cloud** (#25), **(ii) per-task cost ceiling missing** (#11, #12), **(iii) crash-loses-session-state** (#15), **(iv) settings-not-saved-across-version-bumps** (#14). Amendment 6 (cost ceiling) + Amendment 7 (env-var auth) directly answer (i) and (ii). |

---

## 5. Cohort-specific feature needs

The single biggest VIB-187-vs-VIB-189 difference: VIB-187's cohort was **VK refugees** (post-Bloop, primarily solo / small-team). VIB-189's cohorts are **two distinct populations** in active conversation in one Discord:

### Individual / local cohort (dominant)

| Need | Evidence | V1 status |
|---|---|---|
| OpenAI-compatible local-endpoint native (Ollama / vLLM / llama.cpp / LM Studio) | #17, #18, #20, #21 | **Promote to V1** (Amendment 5) |
| Cost ceiling + token-loop detection | #11, #12, #46 | **V1 fast-follow** (Amendment 6) |
| Local checkpoint / instant rollback ("Ctrl-Z for agents") | #24 (community-built `ckpt`) | Roadmap |
| `.clinerules`-style memory-bank persistence | #23 | Aligns with HoliCode skills; document day-one |
| Single binary, `npm i -g <name>`, web UI on localhost | Cline Kanban itself | Already true of HoliChat shell |
| Mobile web rendering | #28, #29, #30 | **V1 polish** (Amendment 8) |
| Browser-back-button as in-app navigation | #41 | Already in HoliChat (VIB-118); flag in README |

### Cloud / remote cohort (minority but vocal)

| Need | Evidence | V1 status |
|---|---|---|
| Env-var-based / non-browser auth | #25, #26 | **V1 MVP** (Amendment 7) |
| Cloudflare Tunnel / Tailscale-friendly deployment | #22, #27 | V1 MVP doc + don't break it |
| Composer draft persistence on disconnect | #28 | **V1 polish** (Amendment 8) |
| Cross-device session sync | #31 | Roadmap (matches VIB-186 V1 PWA premise) |
| Persistent server-mode session pool | #25, #28 | Already in HoliChat session model |

### Both cohorts (universal asks)

| Need | Evidence |
|---|---|
| Per-task cost ceiling + spend dashboard | #11, #12, #46, #47 |
| Plan-review with topical comments | #32 |
| Task DAG (Cline Kanban's strength) | #4, #35, #39 — roadmap-only |
| Selective MCP tool enabling | #34 |
| Memory-bank-style persistent context | #23 |
| Multi-project / multi-workspace dashboard | #39 — roadmap-only |
| Real terminal output during agent execution (not WebGL pool churn) | #6 (energeticlemon Quarterdeck) |

---

## 6. HoliChat positioning vs Cline

### What Cline does that HoliChat should NOT compete on (V1)

1. **Kanban board with task DAG / dependency linking.** Cline Kanban (and `Quarterdeck`) own this. HoliChat V1 = no board.
2. **IDE-integrated agent.** Cline-extension owns this. HoliChat = no IDE bundle.
3. **Multi-mode (Plan / Act / Orchestrator) provider mapping.** Roo / Kilo / Cline-roadmap own this. HoliChat V1 = single-thread chat; modes are roadmap.
4. **Agent CLI / SDK as substrate.** Cline-SDK 3.0 is fresh and well-funded. HoliChat consumes existing agent CLIs (Claude Code, Codex, etc.) — does **not** build a competing SDK.

### What Cline does that HoliChat SHOULD borrow / adopt

1. **Memory-bank pattern (`.clinerules` → HoliCode skills/state)** — HoliChat ships with HoliCode-style persistent context already. **Marketing**: lead with this in README.
2. **`pnpx <name>` / `npm i -g <name>` single-binary install** — HoliChat shell should support this; align with VIB-186 V1 "lean local install."
3. **Multi-executor catalog day-one** — Claude + Codex + OpenAI-compatible local. (Cline supports more; HoliChat's pluggable contract closes the gap.)
4. **In-chat quota / cost surface** — Cline 3.80 shipped this; HoliChat must match (Amendment 6).
5. **Browser-back-button as session navigation** — already in HoliChat (VIB-118); make this a comparison-table win.

### What HoliChat does that Cline does NOT do (the wedge)

1. **Chat-first surface, board-optional.** Cline Kanban is board-first.
2. **VK session import (read your VK history without Bloop).** Cline can't import Roo/VK history.
3. **`one product, two modes` (V1 local + V2 VK-codrive).** Cline is multi-product (extension + Kanban + CLI) but each is its own surface.
4. **AG-UI alignment under the hood.** Cline uses its own SDK protocol.
5. **No proprietary executor lock-in.** Cline pushes their `cline-core` SDK; HoliChat is executor-agnostic.
6. **Native env-var / non-browser-OAuth auth** for cloud-remote scenarios. Cline Kanban currently blocks this cohort.
7. **Stable, opinionated default** — VIB-186 Section 9.1 "fewer opinions, opt in." Cline's three surfaces signal "we're still figuring out our product."

### Comparison-table addition

Add `Cline Kanban` (separate from `Cline VSCode extension`) to VIB-186 Appendix A as a distinct column:

| Capability | HoliChat V1 | Cline Kanban (v0.1.x) | Cline VSCode extension |
|---|---|---|---|
| Surface | Web + mobile | Local web UI (`127.0.0.1:<port>`) | VSCode extension |
| Chat-first | ✅ | partial (Kanban Agent sidebar) | ✅ |
| Board / kanban | ❌ (opt-in via GH) | ✅ (primary surface) | ❌ |
| Auto-worktree | ❌ (opt-in) | ✅ (partial, agents bypass) | ❌ |
| Local-only by default | ✅ | partial (Cline account/cloud coupling) | ✅ |
| VK history import | ✅ | ❌ | ❌ |
| Executors | Claude, Codex, OpenAI-compat (V1); pluggable | Cline-core, Claude, Codex, OpenCode, Droid (built-in) | Cline-core, broad |
| Per-task cost ceiling | (Amendment 6) | ❌ | partial (3.80+ quota-exceeded msg) |
| Env-var auth (no browser OAuth) | (Amendment 7) | ❌ (`CLINE_API_KEY` issues) | ✅ |
| Cross-device session sync | roadmap | ❌ | ❌ |
| Mobile rendering | (Amendment 8 polish) | partial (in progress) | ❌ |
| MCP integration | ✅ holichat-mcp + VK MCP optional | partial | ✅ |
| PR / review | gh deep-link (V1); inline (roadmap) | partial | partial |
| Maintainer state | active (HoliChat MVP push) | active, but Discord-described as "low support" (#7) | active rewrite WIP |

---

## 7. Recommended amendments to V1 MVP (post-VIB-187)

VIB-187 added Amendments 1–4 to VIB-186. VIB-189 adds Amendments 5–9. **None expand budget by more than ~3 days.**

### Amendment 5 — OpenAI-compatible local-endpoint adapter in V1 MVP

VIB-187 Amendment 2 settled on "Codex day-one + OpenCode as good-first-issue community PR." VIB-189 evidence: OpenAI-compatible local-endpoint adapter is the **single highest-frequency executor request** in the Cline community (findings #17–21, ~10 distinct messages).

**Action**: Add a "generic OpenAI-compatible HTTP endpoint" adapter to V1 MVP. Same pluggable `Executor` interface as Claude/Codex. Supports Ollama / vLLM / llama.cpp / LM Studio / any OpenAI-compatible chat-completions endpoint.

**Cost**: ~1 dev-day (re-use existing `OpenAI`-shape stream parser; configuration is just `base_url` + optional `api_key`).

**Marketing payoff**: V1 ships with **three execution paths** — Claude Code, Codex, AND your local Ollama/vLLM/llama.cpp endpoint. Direct answer to the Cline Kanban OpenAI-compatible bug class (#14, #17). **Bigger payoff**: HoliChat becomes the visible default for the entire individual/local cohort that Cline is failing.

Add to **HCT-4 (Pluggable Executor + Codex adapter)** acceptance criteria.

### Amendment 6 — Per-task cost ceiling + spend dashboard (V1 fast-follow)

Cline cohort signal: $505 task (#12), $1k morning (#11), monthly-cost question recurring (#46). Cline shipped quota-exceeded message in 3.80 (#47). HoliChat must match.

**Action**: Add **per-task cost ceiling** (settable in composer; agent aborts on hit) + **spend-since-last-checkpoint** counter in the chat header.

**Cost**: ~1 dev-day. Requires (i) per-message token-count surface from the executor (already partly there via stream-json), (ii) running tally store, (iii) abort-task signal handling.

Add as **HCT-8b (Cost ceiling + spend surface)** in V1 issue list.

### Amendment 7 — Env-var-based / non-browser auth from day one

Cline cohort signal: browser-OAuth-only flow chronically breaks for cloud-remote users (#25, #26, #27). Cloudflare Tunnel + Tailscale users are real (#22).

**Action**: Ensure HoliChat V1 ships with `HOLICHAT_API_KEY` / per-executor env-var support **and** documents the "headless cloud-mode" deployment pattern. No browser-only auth gates.

**Cost**: ~0.5 dev-day if env-var handling already exists in the shell; mostly doc + acceptance-criteria. Add to **HCT-3 (repo structural pass)** acceptance criteria.

### Amendment 8 — Composer draft persistence + mobile-polish (V1 polish)

Cline cohort signal: composer text lost on disconnect (#28), mobile rendering being added by Cline Kanban (#30), Telegram-bot prototype for mobile control (#29).

**Action**: Auto-save composer draft to localStorage on every keystroke; restore on reconnect/refresh. Add a "mobile composer" pass that confirms input flow on iOS Safari + Android Chrome.

**Cost**: ~0.5 dev-day. Roll into **HCT-3** acceptance criteria + existing VIB-175 polish work.

### Amendment 9 — README positioning vs Cline Kanban (V1 launch)

VIB-186 Appendix A has a Comparison Table omitting Cline Kanban (the v0.1.x product released after that spike was written). The launch README must explicitly position against Cline Kanban — the closest direct competitor.

**Action**: Add **Cline Kanban** as a distinct column in the README comparison table. Lead the positioning section with: *"Cline Kanban is board-first; HoliChat is chat-first. We don't compete on the board — that slot is occupied. We compete on whether the chat surface understands you. Plus VK history import and zero proprietary lock-in."*

**Cost**: ~0.5 dev-day. Fold into **HCT-11 (README positioning + comparison table)**.

### Updated V1 budget (post all amendments)

| Source | Days |
|---|---|
| VIB-186 base estimate | 11-12 |
| VIB-187 Amendment 3 (promote opt-in worktree) | +1-2 |
| VIB-189 Amendment 5 (OpenAI-compatible adapter) | +1 |
| VIB-189 Amendment 6 (cost ceiling) | +1 |
| VIB-189 Amendment 7 (env-var auth) | +0.5 |
| VIB-189 Amendment 8 (draft + mobile polish) | +0.5 |
| VIB-189 Amendment 9 (README positioning) | +0.5 |
| **Total V1 MVP** | **~16-18 dev-days** |

Still under 4 calendar weeks of solo dev-time post-extraction. The amendments are *all* directly defensible by community signal.

### Confirmed-without-amendment (still validated)

VIB-186 + VIB-187 cuts that VIB-189 signal **reinforces, doesn't change**:

- **Drop the board** — Cline Kanban occupies that slot; differentiating is cheaper than competing.
- **Session = unit** — chat-first is the celebrated entry point even in Cline Kanban (the "Kanban Agent" pattern).
- **Default = no worktree, opt-in worktree as fast-follow promoted to V1** — Cline Kanban's worktree-per-task is half-broken; HoliChat's opt-in is the strictly better default.
- **`gh` deep-link for PR flow** — community power users have already built MCP equivalents; default doesn't need to be heavyweight.
- **Local-only by default with JSONL state** — Cline Quarterdeck fork chose exactly this stance.
- **Migration as launch headline** — applies to Roo cohort as well, not just VK cohort.
- **One product, two modes (V1 local + V2 VK-codrive)** — even Cline has 3 surfaces; opting for 2 modes is the lean choice.

---

## 8. Windsurf snapshot (bonus pass — triage only)

Windsurf guild (`1027685395649015980`) is the IDE-integrated camp's largest community (Codeium → Windsurf, IDE-bundled chat-first). Time-budget was exhausted before a full export, but the per-product positioning is:

- **Windsurf = chat-first inside an IDE fork.** Same chat-first thesis as HoliChat V1, but bundled with a Codeium-forked-VSCode shell.
- **Reference signal already inside the Cline export**: ahmad_bilal asked *"is kanban already/going to be a standalone software like Windsurf?"* (#8) — users explicitly compare Cline Kanban to Windsurf's standalone-software model. Windsurf is the **standalone IDE-with-chat** reference point.
- **HoliChat's wedge vs Windsurf**: HoliChat is **chat-first WITHOUT bundling an IDE**. Windsurf forces you onto their IDE fork; HoliChat sits beside whatever IDE you use (or none). The "browser + mobile, your machine" value-prop directly contradicts Windsurf's IDE-app distribution.
- **Recommendation**: do **not** add Windsurf to V1 comparison table as a direct competitor — it's an adjacent category (IDE-shell-with-chat). Cite in the roadmap section as one of the "things we're not".

**TBD for follow-up spike** (if signal warrants): export Windsurf `#general`, `#feedback`, `#enterprise` to validate the Codeium → Windsurf migration cohort. Estimated 1-2 h additional.

---

## 9. Risks (additions to VIB-186 §10)

| Risk | Severity | Mitigation |
|---|---|---|
| **Cline Kanban iterates faster than HoliChat** | Medium-high | Stay narrow: chat-first; HoliChat does NOT compete on the board surface. Borrow patterns (memory-bank, single-binary install) without copying scope. |
| **Cline SDK 3.0 becomes the agent runtime de-facto** | Medium | HoliChat is executor-agnostic; if Cline SDK becomes universal, adopt it as one of N adapters. No architectural lock. |
| **Roo-Code migration audience absorbed by Cline (not HoliChat)** | Medium | Per VIB-186 §9.1: HoliChat targets the "chat surface" slice; not chasing the Roo/Kilo IDE-extension audience. Confirmed by Cline's own roadmap (per-mode-provider, Orchestrator mode) — Cline will win this cohort. |
| **OpenAI-compatible adapter compatibility issues** | Low | The cohort tolerates fiddling — Cline Kanban's broken-OpenAI-compatible config has not driven them away. Ship a working baseline; iterate. |
| **Cost-ceiling false-positives** | Low | Default OFF; settable in composer per-task. Users who don't set one don't get blocked. |

---

## 10. Open questions (need user sign-off before HCT-3 dispatch)

Incremental to VIB-187 §11. Carries forward all 8 of VIB-187's questions, plus:

9. **OpenAI-compatible adapter — phase-1.0 (Amendment 5)?** I've placed it at V1 MVP. Worth +1 dev-day, but gates a major cohort. **Recommendation: yes, phase-1.0.**
10. **Per-task cost ceiling (Amendment 6) — V1 fast-follow or roadmap?** Cline shipped quota-exceeded UX in 3.80; if HoliChat doesn't, it's behind the category baseline. **Recommendation: V1 fast-follow (HCT-8b).**
11. **Comparison table — does the user want Cline VSCode-extension + Cline Kanban as separate columns?** Cleanest is one row per product, two rows. **Recommendation: separate columns; lower confusion.**
12. **Windsurf — does the user want a full deep-dive in a follow-up VIB-190?** Or is the bonus snapshot sufficient? **Recommendation: bonus snapshot is enough unless user wants explicit Codeium-cohort sizing.**

---

## 11. References

### Internal
- `.holicode/specs/agent-shell/spike-oss-mvp-scope.md` (VIB-186 + VIB-187 appendix)
- `.holicode/docs/discord-chat-export-recipe.md` (VIB-188)
- `.holicode/scripts/discord-chat-export.sh`
- `.holicode/data/cline-discord-export/` (raw exports, gitignored)
- `.claude/skills/agent-session-protocol/SKILL.md`

### External (Cline-side)
- [`cline/kanban`](https://github.com/cline/kanban) — the product
- [`cline/cline`](https://github.com/cline/cline) — the VS Code extension
- [`dankhole/quarterdeck`](https://github.com/dankhole/quarterdeck) — security-hardened local-first fork
- [cline.bot SDK launch (2026-05-13)](https://cline.bot/blog/introducing-cline-sdk-the-upgraded-agent-runtime) — the runtime pivot
- [`cline/cline#10756`](https://github.com/cline/cline/discussions/10756) — Telegram-bot mobile-control prototype
- [`cline/cline#10446`](https://github.com/cline/cline/issues/10446) — Cline 3.80 terminal regression
- [`cline/kanban#456`](https://github.com/cline/kanban/issues/456) — local Ollama OpenAI-compatible bug
- [`cline/kanban#484`](https://github.com/cline/kanban/issues/484) — provider config not saving across v1.67 → v1.68
- [`cline/kanban#426`](https://github.com/cline/kanban/issues/426) — Cloudflare Tunnel issue
- [`cline/kanban#111`](https://github.com/cline/kanban/issues/111) — vLLM setup reference
- [`cline/cline#10010`](https://github.com/cline/cline/issues/10010) — OpenAI-compatible provider bugs cross-referenced
- [Saoud Rizwan kanban v0.1.14 release notes](https://github.com/cline/kanban/releases/tag/v0.1.14)

### External (adjacent / cited via Cline cohort)
- [`mohshomis/ckpt`](https://github.com/mohshomis/ckpt) — community agent-checkpoint tool
- [`mohshomis/modo`](https://github.com/mohshomis/modo) — Kiro-equivalent built in days
- [Windsurf (Codeium IDE)](https://codeium.com/windsurf) — adjacent IDE-bundled-chat product, comparison reference

---

## 12. Bottom line

**VIB-186 + VIB-187 hold.** VIB-189 adds 5 amendments (5-9), all defensible by community signal. The biggest re-frame is **context, not direction**: Cline launched their own kanban product into VK's vacated slot, and a community fork (`Quarterdeck`) already exists. HoliChat is **not building Cline Kanban**; HoliChat is building the **chat surface that respects local-first + your-providers + no-browser-OAuth-lock-in** — exactly the wedge the disaffected Cline-Kanban audience (and the post-Bloop VK refugee audience, and the Roo-Code orphan audience) are looking for.

**Two cohort imperatives for V1 launch:**
1. **Individual/local cohort** — OpenAI-compatible local endpoint must be Day 1.
2. **Cloud/remote cohort** — env-var auth + Cloudflare/Tailscale must "just work" Day 1.

Both are sub-1-day additions to the V1 MVP. Both directly answer the dominant pain in Cline's community right now.

**Confidence:**
- **High** for V1 cut (Amendments 5–9 are all small + community-signal-backed).
- **High** for the "don't compete on the board" stance — Cline Kanban + Quarterdeck make this conclusive.
- **Medium-high** for the cohort split — individual/local clearly dominates Cline's community; cloud/remote is a vocal minority. VK community (VIB-187) was the inverse weighting (more migration / cloud-flinch). HoliChat's V1 must answer both, which the amendments cover.

**One-line summary for callback:** *VIB-186 + VIB-187 hold; +5 amendments (OpenAI-compat-local adapter, cost ceiling, env-var auth, draft+mobile polish, README positioning vs Cline Kanban). New context: Cline launched their own kanban product in March 2026 — HoliChat differentiates on chat-first + local-first + no-cloud-lock-in.*

---

## Appendix A — VIB-189 A2A handoff context

Dispatched from session `9192e00c-2b14-4cb6-8f97-eb424647bff7` via A2A invocation `2026-05-18T15:25:00Z-vib189`. On completion, this session sends a callback with `intent: callback`, `status: complete`, `max_hops: 0`, summarising PR URL + channels exported (5) + threads (7) + findings count (48) + MVP-cut amendments (5 — Amendment 5/6/7/8/9 above) + Windsurf-pass status (triage-only).

## Appendix B — Raw export inventory

Stored under `.holicode/data/cline-discord-export/` (gitignored). Per-channel directories each contain the raw DCE JSON + a `.flat.txt` (line-per-message `timestamp | author | content`) for grep-friendly downstream analysis + `index.md` summary.

| Directory | Messages | Window | Notes |
|---|---|---|---|
| `community-kanban/` | 517 parent + 35 thread | 2026-01-01 → 2026-05-18 | Forum, 6 threads incl. 3 active |
| `community-roo-migration/` | 48 | 2026-04-21 → 2026-05-13 | Channel created post-Roo-Code-shutdown |
| `community-general/` | 536 | 2026-04-10 → 2026-05-18 | Channel only (200+ threads skipped for time-budget) |
| `community-contributors/` | 33 | 2026-03-04 → 2026-05-15 | Channel only |
| `community-beta/` | 509 + 10 thread | 2026-04-30 → 2026-05-18 | SDK beta recruitment |

Skipped (403 forbidden): `Support / ai-models`, `Support / support-tickets`, `Support / support-live-chat`. These would have given higher-signal bug data; their absence is a known gap in this analysis.
