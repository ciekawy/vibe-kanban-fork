# VIB-190 Spike — VK Discord deep-content synthesis (semantic, 7K msgs → MVP signal)

| Field | Value |
|---|---|
| Issue | VIB-190 |
| Parent | VIB-98 |
| Related | VIB-186 (MVP scope), VIB-187 (VK community GH validation), VIB-188 (DCE recipe), VIB-189 (Cline deep-dive), VIB-52 (per-area decomposition canon) |
| Phase | Validation spike (docs only) |
| Status | spike-complete; awaiting orchestrator review |
| Branch | `vk/78ab-vib-190-vk-disco` (PR target: `feature/agent-shell-poc`) |
| Time-box | 3 h (actual ~2 h 30 min) |
| Corpus | `.holicode/data/vk-discord-export/` — 622 JSON files, 5,952 non-system msgs, ~386 distinct authors, 1,816 attachments (~836 MB) |
| Window | 2025-10-03 → 2026-05-18 (peak: 2026-01 with 2,396 msgs; post-shutdown trickle: 224 msgs across 2026-04 + 2026-05) |
| Today's date | 2026-05-18 |

---

## 1. Methodology notes (for future analysts)

The corpus is **mixed-language (EN-dominant, occasional PL/CN/JA), high-noise, high-power-law**: top-30 threads account for >40% of total non-system messages; the remaining ~590 threads are mostly 1–8 message Q&A or bug reports. A naive keyword grep is brittle (the dispatch issue warned about this); a single-pass LLM read of the whole corpus would burn the time-box. The pipeline below is what actually worked.

**Layer 1 — Structural pre-pass (jq + bash).** Extracted per-thread metadata (msg count, unique authors, attachment count, time range, first-author, first-msg excerpt) into `.holicode/data/vk-discord-export-work/threads-meta.jsonl`. Built a flat `all-msgs.txt` (1.1 MB, 5,952 lines) keyed by `[dir/short-thread-name] author: content` so downstream `grep` operations can cite back to source threads without re-scanning JSON. **Total pre-pass time: ~3 min.**

**Layer 2 — Engagement ranking + cohort sketch.** Sorted threads by message count; isolated the top-50 high-engagement threads (full readable transcripts saved to `top-threads-flat/`). Author histogram identified the team-vs-community split (Louis-vk 1,269 msgs / Solomon 271 / Gabe 137 / Alex 116 are VK staff; top community voices are Hky 110, mickmister 128, gsxdsm 98, Stratus 95, ArifBadsha 93, XpanderTN 90). Time-distribution histogram located the peaks (Jan–Feb 2026 = 65% of all messages; shutdown announced 2026-04-10, post-shutdown trickle is real but small).

**Layer 3 — LLM-assisted thematic coding on top engagement.** Read top-10 threads in full (avg ~80 msgs each). Took partial notes from threads 11–25 by scanning excerpts. Extracted: pain category, cohort (solo / team / cloud-remote / individual-local), VIB-52 area mapping, severity, frequency-proxy.

**Layer 4 — Fragment search over the flat corpus.** Targeted searches grouped per VIB-52 area, plus cross-cutting axes (cost, performance, mobile, auth, fork, migration). Search fragments chosen to be ASCII-stable across PL/EN switches and resilient to typos ("worktree", "opencode", "codex", "MCP", "self.host", "ollama|vllm|llama.cpp", "shutdown|sunset|community.maintained|fork", "cost|quota|credit|spend|\\$[0-9]"). Single-word competitor names (`roo`, `cursor`, `cline`, `conductor`, `windsurf`, `antigravity`) hand-validated to drop false positives.

**Layer 5 — Validation matrix per VIB-52 area + sibling spike amendments.** Mapped findings to the VIB-52 KEEP/EXTRACT/ADOPT/REPLACE/REWRITE verdicts and to VIB-186/VIB-187/VIB-189's existing amendments.

**Citation rule used throughout**: every claim about VK community has a thread-filename + 1-line quote, attributed by Discord handle. Discord ToS — quote sparingly. Where the cited author is a known brand or product owner (jaeko44/virtengine, Felipe Rosa/Namastex, HearmemanAI, mickmister, CydeSwype/vk-bridge), the brand is named because the message itself is a public product announcement. Where the cited author is a regular community member, the handle alone is used.

**Adaptations from the methodology brief**:

1. **Power-law engagement** meant the top-30 thread reading yielded ~80% of the signal — the long-tail sample (~15 random threads, msg_count 4–7) added almost no new finding categories beyond what fragment search surfaced.
2. **Polish-language content was negligible** (≈0% of the corpus). The PL/EN-hybrid concern was a non-issue for this specific export; the user-flagged mitigation (ASCII fragments) still applied because of typos and concatenated tech terms.
3. **Attachments are 95% screenshots of UI errors/states**, not load-bearing content. Selective inspection by filename + adjacent text context is enough; opening images was unnecessary for any single claim in this spike. See §8 for the catalogue.
4. **The orchestrator's own posts (Szymon, 142 msgs)** are in the corpus and are technical-investigation-grade signal of high quality — but they cannot be cited in the public-bound HoliChat content without privacy implications. See §7 for the scrub list.

---

## 2. Top engagement map (top 30 threads)

Ranked by Default+Reply message count (excluding system-only messages and parent-channel buckets). All threads are from `vk-discord-export/general/` unless prefixed `[bugs]`. Intent classes: **BUG** = filed problem report; **QA** = question-and-answer; **FEAT** = feature request / wishlist; **STRAT** = strategic / meta / market; **SENT** = sentiment. Cohort tags: **solo** / **team** / **cloud-remote** / **ind-local** / **mixed**. VIB-52 area letters per the canonical decomposition (A–F).

| # | Msgs | Att. | Thread (truncated) | Intent | Cohort | VIB-52 area(s) | Severity |
|---:|---:|---:|---|---|---|---|---|
| 1 | 112 | 16 | "OpenCode executor error: I/O error: empty response body" | BUG | mixed | A, D | blocker |
| 2 | 90 | 6 | "Hello anyone facing this issue? After [Ubuntu npx]" | BUG | ind-local | C, F | blocker |
| 3 | 72 | 0 | "Vibe Kanban Cloud" launch thread | STRAT | mixed | B, E | feature |
| 4 | 63 | 6 | "——————" (auto-merge confusion) | BUG | solo | C, D | annoyance |
| 5 | 53 | 2 | "Can someone help me set up this for [Windows opencode]" | QA | ind-local | A, C | blocker |
| 6 | 51 | 6 | [bugs] "one repo stopped working" | BUG | solo | C | blocker |
| 7 | 50 | 10 | "I'm not an opencode user so would be" (opencode multi-model) | QA | mixed | A, D | annoyance |
| 8 | 49 | 7 | "quick questions" (zed/cursor/auto-merge) | QA | solo | A, C, D | annoyance |
| 9 | 48 | 7 | "Hi, I just installed Vibe Kanban, it is [slow with large data/]" | BUG | mixed | C, D, F | annoyance |
| 10 | 43 | 4 | "GitHub - openai/symphony" (Symphony / Bosun discussion) | STRAT | mixed | A, B | feature |
| 11 | 40 | 11 | "Thread" (Copilot CLI codegen-not-written-to-worktree) | BUG | ind-local | A, C | blocker |
| 12 | 35 | 4 | "Anyone having issues with running docker" | BUG | mixed | C | annoyance |
| 13 | 35 | 0 | "You can also have an agent create an [issue/PR via MCP]" | FEAT | mixed | B | wishlist |
| 14 | 33 | 6 | "@everyone We just launched: Remote Access 🌥️" | STRAT | mixed | E, F | feature |
| 15 | 33 | 1 | "Anyone else has this error? [Bash hook spam]" | BUG | solo | A | annoyance |
| 16 | 33 | 2 | "there is some proxy added for VK preview [breaks self-host]" | BUG | cloud-remote | C, E | blocker |
| 17 | 31 | 6 | "@Louis Is there a [PR-from-issue feature]" | FEAT | mixed | B | wishlist |
| 18 | 30 | 3 | "Hey guys, I need some urgent help 🙏 [Migration]" | BUG | solo | E | blocker |
| 19 | 29 | 0 | "Hello everyone," (introductions / first-time setup) | QA | ind-local | C, F | annoyance |
| 20 | 29 | 3 | "How can I do thatt [tooling/config]" | QA | solo | A | annoyance |
| 21 | 28 | 2 | "I'm trying to set up the dev server, but" | BUG | ind-local | C | blocker |
| 22 | 27 | 4 | "Hey guys, I work across multiple [repos]" | FEAT | mixed | A, B | wishlist |
| 23 | 27 | 9 | "I get this when I tried with my current [auth]" | BUG | cloud-remote | E | blocker |
| 24 | 27 | 3 | "has anyone had an issue recently with" (Codex regression) | BUG | mixed | A | blocker |
| 25 | 26 | 0 | "GitHub - steveyegge/beads" (Beads as competitor/companion) | STRAT | mixed | B, F | feature |
| 26 | 25 | 7 | "anyone had the same issue?" (executor crash) | BUG | mixed | A | blocker |
| 27 | 24 | 1 | "Hey, quick q. Is there a way to see the" (workspaces UX) | QA | mixed | D, F | annoyance |
| 28 | 24 | 0 | "I've been using VK for a few months now [sentiment + asks]" | SENT | mixed | F | n/a |
| 29 | 23 | 0 | "Hey, is there a simple way to" (queue / task-chain) | FEAT | mixed | B | wishlist |
| 30 | 23 | 0 | "New Feature?" (chained tasks / dependencies) | FEAT | mixed | B | wishlist |

**Engagement-map observations** (not findings, just statistical context):

- **Top 10 threads are 60% bug reports** (BUG-tagged: #1, #2, #4, #5, #6, #9; plus #11). Bug-density at the top is consistent with VK being a young product under heavy daily use — not with a stable platform.
- **Area A (CLI orchestration / executors) and Area C (runtime / worktrees) appear in 21 of 30 top threads.** These are *where users hit the floor*. Area B (board) appears in only 6, Area D (chat) in 7, Area E (multi-user) in 4, Area F (shell) in 6. The numerical bias matches VIB-186's bet that *the agent-execution + worktree surface is the load-bearing UX*, not the board.
- **OpenCode is over-represented in pain reports**: 7 of the top-30 mention OpenCode by name (threads #1, #5, #7, #11-via-context, #21, plus several in bugs/). VIB-189's recommendation (OpenAI-compatible local-endpoint adapter as V1 MVP, OpenCode adapter as good-first-issue) is reinforced — OpenCode users are the largest non-Claude cohort and the largest source of inbound bug reports.
- **Cohort split (top-30)**: `mixed` 14, `solo` 7, `ind-local` 5, `cloud-remote` 3, `team` 1. Solo + ind-local + cloud-remote are *all* "individual" cohorts. Team-shape work is barely present in top-30 (the one explicit `team` is the launch announcement). This **strongly validates VIB-186 V1's "solo / personal" framing as the primary cohort**, with cloud-remote as a fast-follow / V2-adjacent.

---

## 3. Per-VIB-52-area validation (A through F)

Each area: VIB-52 verdict recap → sibling-spike take → Discord evidence (≥3 thread citations) → HoliChat MVP-scope implication.

### 3.A — CLI orchestration / executors

- **VIB-52 verdict**: EXTRACT-AS-CRATE + adopt ACP. Lift `crates/executors/` into a standalone `coding-agent-harness` crate; keep VK as one consumer; migrate adapters to ACP-backed where stable.
- **VIB-186/187/189 take**: V1 ships Claude + Codex + (Amendment 5) OpenAI-compatible local-endpoint adapter; OpenCode/Gemini/Cursor seeded as community good-first-issues on a pluggable `Executor` interface; document the contract.

**Discord evidence (validates + extends)**:

1. **`Solomon` in `[general/OpenCode executor error_]`** (the top thread): *"opencode model name needs to be prefixed with provider name … it should be 'openai/gpt-4.1-code' … We'll fix the model list to make it work with environment variables defined in the profiles settings."* — Maintainer-confirmed: model-name disambiguation across executor providers is a known UX bug class, and the model-selector ↔ env-var ↔ profiles split is the root cause.
2. **`ArifBadsha` in same thread**: *"the agent name in setting is misleading … 1 agent (Opencode) and 1 default agent is only allowed?"* — Direct evidence that the *agent + model + variant + profile* concept overlap is too rich for casual users.
3. **`pejlej` in `[general/Thread … Copilot CLI`** (40 msgs): *"The code is not being written to the files in the worktree. I can't tell where or even if the changes are being applied … It's pretty clear that VK is pretty much unusable at this point."* — Executor adapter regressions (Copilot CLI 0.0.119 in this case) silently break the end-user contract. The opening for a "stable-adapter" tier vs "experimental-adapter" tier is real.
4. **`TheScrapperr` in `[general/Hi, how do these commands work_`** (17 msgs in adjacent thread): *"opencode is installed and works from CMD … In Vibe Kanban … OPENCODE is detected (no more 'Not Found' warning). I start an attempt … the agent never seems to run. It feels like the OpenCode agent is detected but never actually invoked on Windows."* — Windows OpenCode invocation is a separate fragile path from detection. Cross-platform executor support is more brittle than the docs suggest.
5. **`HearmemanAI` in general (sentiment)**: *"I've modified Vibe Kanban to enable multi agent orchestration and personalizing sub agents with enhanced MCP endpoints for tracking agents metadata and a corresponding Claude Code skill and hooks system that ensures sub agents leave comments on tickets outlining their work so I can keep track of my projects."* — Power users are already wrapping VK with their own orchestrator + skill + hook layers. This is exactly the HoliCode pattern; HoliChat shipping the contract first-class would meet existing demand head-on.
6. **`visionik` in general**: *"i want to implement a new executor for an additional coding agent. this agent doesn't implement session forking, so i don't think i can implement spawn_follow_up (i'd return an error). how much will that affect vibe-kanban usability?"* — Direct community ask for "how do I add an executor?" The pluggable contract VIB-186 D6-(e) is real demand.
7. **Fragment counts** (for triangulation): `opencode` 402 mentions, `codex` 161, `gemini` 72, `droid` 32, `cline` 15, `kimi` 2, `ollama|vllm|llama.cpp` 3, `mcp` 261, `acp` 9. **The local-LLM cohort (Ollama/vLLM/llama.cpp) is much quieter in VK Discord than in Cline Discord (VIB-189 §3.3)** — only 3 mentions. VIB-189's Amendment 5 (OpenAI-compatible local-endpoint adapter as V1 MVP) is still right (the Cline cohort overlaps with HoliChat's target), but the *VK* cohort by itself doesn't pressure that decision.
8. **`xxxx` in general**: *"Does Vibe Kanban support (or plan to support) automatic switching between API keys/accounts/providers when a usage limit/rate quota is hit - so tasks continue without surprise failures? … In the Every Code fork of the Codex CLI, I've seen mention of automatic switching between multiple accounts/keys."* — Adjacent ask: provider/key fallback chains. Bigger than V1; flag as roadmap.

**Holding**: VIB-52's EXTRACT-AS-CRATE verdict holds; nothing in Discord contradicts it. VIB-186/187/189's "Claude + Codex day-one + pluggable interface + OpenAI-compat-local from VIB-189" cut is reinforced. **Add**: the *adapter-quality tier* (stable / experimental / community) as a docs-level concept for HCT-3 onboarding, so users hit the same surprise less often.

### 3.B — Agile Board / issues / projects

- **VIB-52 verdict**: REPLACE-WITH-PLANE for issues/projects; KEEP VK's workspace+session+MCP layer as a thin shim.
- **VIB-186/187 take**: V1 = **DROP the board entirely**; optional GitHub Issues passthrough (RO + create) behind a settings toggle. V2 = passthrough VK board via live co-drive (VIB-174). Plane.so was *not* picked because VIB-186 reframed the wedge as "chat surface, not tracker" — agreeing with VIB-52 that VK should outsource the tracker but disagreeing on which tracker.

**Discord evidence (mostly validates V1 cut; refines V2 / extends roadmap)**:

1. **`Yassin` in general** (concentrated cohort statement): *"The new workspace / multi-repo / project / cloud team collaboration model is really confusing and adds a bunch of overhead I don't need. I'm not collaborating with anyone. I don't have a team. I just want a lightweight flow: Create tasks → move them forward → hand off to OpenCode … If the product direction is 'team Kanban,' that's fine — but I'd strongly suggest a Solo Mode / Minimal Mode."* **Verbatim statement of the V1 cut by a VK user**, in VK's own Discord. Parallels VIB-187's #2813 ("issue-level chat for exploratory planning") insider validation.
2. **`Paul` in general**: *"I LOVED vibe kanban like 3 days ago, and basically stopped using it after the new update. Would pay to get the old version back. It's too complicated - loved the simplicity before."* — Sentiment marker for the "new workspaces UI is overload" cohort.
3. **`Fabio` in general**: *"I came from beads a TUI tool that loads a simple kanban and was happy with the initial VK experience but it has changed so far away from the initial experience that it is now more work and confusing to use it than ever before … now lots of people are just dropping off because it no longer connects."* — Independent confirmation; mentions [beads](https://github.com/steveyegge/beads) (also discussed in thread #25) as the *simpler-board* point of comparison. Beads is closer to what users wanted than what VK shipped.
4. **`sathish316` in general**: *"Has Vibe Kanban become more buggy after it switched to Workspace model … The best part of this project was simplicity and can't believe that's gone in less than 2 months."* — Third independent voice. Three is a cohort.
5. **GitHub Issues integration cluster**: `github issues|gh issue|github.com/.*/issues` → 54 mentions in corpus. **`Fabio` in `[general/Vibe Kanban Cloud]`**: *"Is there also a way to have VK work/sync on issues we already have in GitHub? … the initial goal is to not have to repeat the details to an agent, so I can just use my GH issue details to trigger an agent."* + **`Louis` reply**: *"Realistically probably within next two weeks on this one."* (2026-02-03; never shipped before Bloop sunset.) — VIB-186 D1-(b) (optional GitHub Issues passthrough) is the right cut and lands the post-shutdown audience that has been waiting two months for the feature.
6. **`dannybrown` in general**: *"What do u think of a project-manager orchestrator agent that integrates via MCP, decomposes work into atomized tasks (with approval), and executes them via a generated DAG to control parallelism, planning, and QC?"* + **`Nick C` in general**: *"I'd love to see [is] the ability to assign parent/child and dependent/dependency relationships between tasks … this also opens the door for the parent task to act as an orchestrator."* — Task-DAG / sub-issue / orchestrator-from-issue is a real but minority ask. Maps to VIB-189 §6 ("don't compete on the board; promise as roadmap") — HoliChat V1 ships it as a HoliCode-side orchestrator concern, not as a board feature.
7. **`Linear` 12 mentions, `Jira` 17, `Forgejo|Gitea` 11, `Plane.so` 0.** — Notable: **Plane.so is absent from the entire VK Discord.** The VIB-52 REPLACE-WITH-PLANE recommendation has zero community pull behind it. The community talks about GitHub Issues, Linear, Jira, Forgejo, and the *idea* of a kanban board — not Plane. VIB-186's pivot away from "replace with another tracker" is the better cut.
8. **`Steph` in general**: *"Is it possible to fork a chat in vibekanban and make a new session with the fork?"* — Confirms session-level operations (branch, fork, archive) matter; tracker-level ones (sprint, milestone, label) don't show up.

**Holding + amend**: VIB-186's "DROP the board for V1, optional GH-Issues passthrough" cut is **strongly validated** by three independent insider voices (Yassin, Paul, sathish316, plus thread #28 "I've been using VK for a few months …"). VIB-52's "replace with Plane.so" cut is **not echoed** by the VK community; VIB-186's reframe (drop, don't replace) is the better call. **Add**: GitHub Issues passthrough is the *one* board-adjacent feature where users actively wait — promote acceptance criteria for HCT-6 to include "responds to the 2026-02-03 Fabio ask: list issues from GH, kick off a session on one, deep-link back."

### 3.C — Agentic runtime environment (worktrees, dev server, preview, scripts)

- **VIB-52 verdict**: KEEP git/diff/preview crates (durable, differentiated); delegate dev-environment to Coder (or DevPod) via devcontainer.json; VK's setup/cleanup scripts are a weaker subset of the spec.
- **VIB-186/187 take**: V1 = one repo per session, current branch, **no worktree by default** (Amendment 3: opt-in worktree promoted to V1 MVP). VIB-189 added: per-worktree setup-hook on roadmap.

**Discord evidence (strongly validates + extends with concrete pain catalogue)**:

1. **`SysSwing` in `[general/Hi, I just installed Vibe Kanban`** (48 msgs): *"my .git is 52M, which is fine I guess … 30G ./data … I confirm I get VK very slow if there is my /data folder. Could you implement a fix? I'm not sure why VK is impacted by the content of the folder, doesn't seem normal / required."* + **`Solomon` reply**: *"Does your data folder contain many small-sized files or a low number of large files?"* — **Major perf finding**: VK back-end touches the working tree (not just `.git`) and slows by orders of magnitude on large gitignored asset folders. This is in the same class as Cline Kanban's OOM-on-indexing (VIB-189 #9, code6\_ heap-limit). HoliChat V1 must explicitly **not scan the working tree by default**; rely on `.gitignore`. Validate in HCT-3 acceptance criteria.
2. **`Iggy` in general**: *"Vibe Kanban worktrees are taking 30G."* + **`zygote` in general**: *"i have a big homelab rig, am exposing the vibe-kanban ui over cloudflared-tunnel."* — Reinforces VIB-186's worktree-cost finding (Trigger.dev's 9.82 GB / 2-repo number) with another concrete case. Per-worktree disk pressure is real and unprompted.
3. **`Topachi` in `[bugs/one repo stopped working]`** (51 msgs, top bugs thread): repo-specific worktree corruption that survives db wipe + cache wipe + git-hook disable; user fixed by *"creating a completely fresh new repo with not git connections whatsoever."* — Self-diagnosed: *"i suspect it might have been an issue related to worktrees."* The auto-worktree pattern can corrupt state irrecoverably; reproducible recovery path = nuke-and-start-over. Same class as Claude Code #46444.
4. **`pejlej` in `[general/Thread`** (40 msgs, Copilot CLI codegen-not-applied): *"The codegen is emitting code but it's not appearing in the worktree. Unfortunately I can't continue to use VK."* — Adapter+worktree interaction is fragile across executor changes. HoliChat's "no worktree by default" lets the user attribute failures to one layer.
5. **`acrobat3` in `[general/——————]`** (63 msgs, auto-merge confusion): user thought VK was auto-merging; Louis clarified *"There is no auto merge, you have to hit the merge button"* — but the **bigger flinch** from this thread was `acrobat3`'s subsequent: *"How to prevent auto-update? … Can I revert to previous release?"* and Louis: *"I think it's unlikely that's possible due to database migrations."* **Three flinches in one thread**: opaque agent-vs-VK ownership of git ops, automatic version updates (`npx` always-latest), one-way DB migrations. The Bloop sunset has retired the auto-update concern, but it informs HoliChat: ship a *pinned* CLI launch path and a clearly-documented downgrade story.
6. **`lmoik` in general**: *"Are there any plans to support sandbox environments on a per-branch basis? The main use case would be isolated database testing. Git worktrees have already been a huge productivity boost with the branching/merging workflow that VK is using, and I think per-branch sandboxes would take it even further."* + **`gkgoat` in general**: *"are there plans for docker containers or other optional host isolation? i already use vibe-kanban and have benefitted but ai slip-ups are surprisingly common, and i want those to be revertable in the case it is worse."* — Per-branch sandbox / container isolation is a genuine wishlist item, not blocker. VIB-52's "delegate to Coder/devcontainer" verdict aligns. **`devcontainer` fragment** appears 2 times, **`docker`** 109 times, **`devpod|gitpod|codespaces`** 0. Docker is the community's mental model for sandbox; devcontainer + Coder are not on the VK Discord radar. Surface this as a roadmap *integration* not as the default story.
7. **`SHAH` in `[general/can i predefine repo settings in the`** (long config JSONC pasted): a complete community-imagined `.vibe_kanban/settings.jsonc` — declares `dev_script`, `setup_script`, `parallel_setup`, `copy_files` (incl. `.env`), `ignore_files`, `fallback_models`, `success_cleanup_script`, `auto_pr`, `auto_merge`, `auto_next`, plus a `cleanup_script` that *invokes opencode to call the vibe-kanban MCP to start the next workspace*. **This is a HoliCode-style declarative project config, written by a user.** The combination of (a) declarative project config + (b) HoliCode-style skill triggers + (c) auto-orchestrator hooks is *exactly* HoliChat's wedge. HCT-3 acceptance criteria should leave room for a future `.holichat/project.{yaml,jsonc}`.
8. **`Marin` in general**: *"With VK, I really feel in flow with no friction at all to parallelise as much as possible. My bottleneck is now getting tickets / specs ready fast enough before my agents run out of work to do."* — Sentiment confirming the parallel-agents-on-worktrees workflow IS the killer feature when it works. HoliChat must not break that workflow by accident on the opt-in path.
9. **Fragment counts**: `worktree` 281 mentions, `docker` 109, `dev server` 173, `setup script` 36, `sandbox` 21. The dev-server / preview surface is heavier than any other Area C sub-feature in the conversation.

**Holding + extend**: VIB-52's "keep git/diff/preview, delegate envs" is correct. VIB-186/187/189's opt-in-worktree V1 cut is **dramatically validated** by Topachi (#3), acrobat3 (#5), Iggy, gkgoat, lmoik. **Add to HCT-3 acceptance criteria**: (a) do not scan the working tree by default; (b) ship a pinned CLI launch path with an explicit downgrade story; (c) declarative project config (the SHAH proposal) on the roadmap, not the MVP. **Update HCT-8 (opt-in worktree)**: add the per-branch-sandbox idea (lmoik, gkgoat) to its post-MVP roadmap section, framed as Docker delegation rather than a built-in sandbox.

### 3.D — Session chat UI / rendering

- **VIB-52 verdict (chat-shell + Area D)**: Layered migration — assistant-ui first; AG-UI compatibility for the SSE layer second; AionUi fork only if abandoning Rust. CopilotKit + AG-UI is the long-term protocol bet.
- **VIB-186/187 take**: HoliChat already inherits the chat-first UI from `experiments/agent-shell/` (assistant-ui + AG-UI). V1 = chat IS the product; board is dropped.

**Discord evidence (validates by absence of contradiction + adds latency/diff-rendering signals)**:

1. **`assistant-ui` / `copilotkit` / `ag-ui` fragment counts in the VK Discord**: **0 / 0 / 0.** The chat-framework selection debate is invisible to VK users. They care about *behavior* (responsive, diff-clear, doesn't lose my text) — not which framework renders it. VIB-52's library-choice verdict is below the user-visible threshold; HoliChat can ship its layered migration without community pushback.
2. **`SysSwing` in `[general/Hi, I just installed Vibe Kanban`** (cross-cited from §3.C): *"even 23 sec sometime … but content takes 20sec to load."* + **`Alex` reply**: *"You could try the new UI in Settings > General / Beta Features / Enable Workspaces Beta, the diff is much faster with it!"* — Chat-message-loading latency and diff-rendering latency are the two **biggest perceived chat-UX defects**. HoliChat V1 inherits assistant-ui (which is fast); explicitly hold this lead.
3. **`Iggy` in general**: *"On iPhone (Safari, Chrome) only the To Do and In Progress columns are visible, and it's not possible to scroll to the other ones without physically changing phone orientation."* + similar from `ogge`: *"How can I revert to old UI? New UI is not working very good on mobile right now."* — Chat-pane mobile responsiveness is unfinished in VK. HoliChat V1 (VIB-186 + VIB-189 Amendment 8 polish) is the **direct answer**.
4. **`marmoure` in general**: *"the diff check is messed up, it needs to be looked at in the old UI it was working well. now If add one line it will show the whole file as changes."* — Diff-rendering regression in the new VK UI. The chat-rendering deep research (`chat-rendering-layer-spike.md`) flagged the diff layer; this is independent confirmation that *diff is part of the chat surface*, not separate.
5. **`Jacek Tomaszewski` in `[bugs/Claude Code response disappear(flickering)`** (16 msgs): chat response disappears intermittently in sidebar. Frontend-state-management quality is contested in the new UI.
6. **`mickmister` in general** (cross-cited from §3.A): describes an external tool that uses VK's *undocumented* http/ws API because the MCP surface isn't full-featured enough — *"the http/ws API is ever-changing, so not the best situation … embracing the chaos thus far."* HoliChat's stable AG-UI + MCP surfaces are the antidote.
7. **`Steph` in general**: *"Is it possible to fork a chat in vibekanban and make a new session with the fork?"* — Native chat-forking is asked-for; assistant-ui supports message branching first-class (VIB-52 Area D currency check noted this). HoliChat inheriting this is a marketing win, not new work.
8. **`Iggy` in general**: *"Chrome crashes - constantly getting 'Aw, snap!' crashes on Chrome with error code 5."* — VK's chat pane has memory-bloat bugs on long conversations. The lean assistant-ui + AG-UI stack does not have this class of bug at the same severity (per VIB-52 currency check).

**Holding**: VIB-52's layered-migration cut + VIB-186/187/189's "HoliChat already inherits the right UI" cut both hold. **Add**: explicit "we do not lock you out of mobile, we do not flicker the chat sidebar, we do not break diff rendering" comparison table line vs VK in HCT-11 (already covered by VIB-189 Amendment 9; reinforce with the four citations above).

### 3.E — Multi-user platform (auth, sync, tenancy, storage)

- **VIB-52 verdict**: KEEP ElectricSQL for read-path sync; REPLACE custom Rust auth with `better-auth-rs` (or Better Auth as a Node sidecar).
- **VIB-186/187 take**: V1 = local-only deployment, no auth, no multi-user (HoliCode-style). V2 = VK live co-drive — VK keeps its auth/sync layer. No HoliChat MVP work on Area E.

**Discord evidence (mostly orthogonal to MVP; surfaces concrete cloud-remote pain)**:

1. **`fox` in `[general/Vibe Kanban Cloud]`**: *"I use it for work, but this company doesn't allow Google or GitHub account specifications. If there are no other options, I might just have to give up using it."* + **`Stratus` reply**: *"You could also fork and hack away at it to attempt to remove authentication!"* — Corporate / enterprise / firewall users cannot install VK Cloud due to OAuth-only auth. HoliChat V1 ships without VK Cloud's auth coupling — the corporate user simply runs locally.
2. **`Felipe Rosa ॐ (Namastex)` in general**: *"We have a highly active fork of VK, adapted to other usecases, where we're keeping in sync with backend changes (we use the executors for tasks, serverless agent runs, amongst other). I'd like to touch base with you guys for potential an alliance."* — Active alternate-fork population already exists. The fork population is *the* HoliChat V1 audience.
3. **`Louis` in `[general/@everyone We just launched: Remote`**: *"This is improving the experience of running VK on a VPS or some dedicated box, where you might not have a GUI/browser. Need to improve config and login."* — VK team's own admission that headless / VPS / no-browser auth is unfinished in VK. VIB-189 Amendment 7 (env-var auth) is the right answer for the cloud-remote cohort; this is independent VK-side confirmation.
4. **`CydeSwype` in `[general/@everyone We just launched`**: *"I already had tunneling from Cloudflare running and was doing a lot of prompting from my phone for the last couple months."* + **`Taiylor` in general**: *"I'm doing that now. Then I can vpn home and do dev work while I'm picking up the kids from school"* + **`Stratus` in general**: *"You can also self-host the sync service to manage the auth yourself via your own GitHub app."* — Cloudflare Tunnel + Tailscale + manual sync-service self-host is the **already-in-use cloud-remote pattern** for VK users. HoliChat's Amendment 7 must just not break this — env-var auth + Cloudflare/Tailscale compatibility.
5. **`Reality-X` in general**: *"now some security things to consider. I would never put something like this on the internet since it doesn't look like vk has any sort of auth, any random person could come along and burn up your bank account w/ AI usage."* + **`mickmister` in general**: *"I also recommend using it in docker and with an auth layer like keycloak/pomerium. But mainly due to the --dangerously-skip-permissions flag and general unpredictability of agents."* — Auth + cost-runaway flinches converge. VIB-189 Amendment 6 (per-task cost ceiling) addresses the cost half; this is independent VK-side validation.
6. **Fragment counts**: `self-host` 68, `auth|login|signing in` 86, `oauth` 22, `electric` 13, `supabase` 11, `multi-user|teammate|invite` 6, `VK Cloud / cloud project / cloud sync` 129. **Self-host is a 10× larger conversation than multi-user/team.**

**Holding**: VIB-52's KEEP-ElectricSQL is orthogonal to HoliChat V1 (no sync engine ships in V1). VIB-186 "no auth, local-only" V1 cut is **directly validated** by `fox` (#1) and the entire self-host > multi-user fragment ratio. **Confirm VIB-189 Amendments 6 (cost ceiling) and 7 (env-var auth) without amendment** — VK Discord adds three independent voices (`mickmister`, `Reality-X`, the Stratus tunnel pattern) to the cohort already documented in Cline Discord.

### 3.F — Application shell + plumbing (Tauri, drafts, ts-rs, MsgStore)

- **VIB-52 verdict**: KEEP Rust backend; REPLACE MsgStore with NATS JetStream when multi-node (keep tokio broadcast in-process); DROP Tauri → PWA; KEEP ts-rs; STANDARDIZE draft persistence.
- **VIB-186/187 take**: V1 = web app (browser + mobile); no Tauri; AG-UI under the hood. Same Bun + Hono + assistant-ui shell as the experiment.

**Discord evidence (validates DROP-Tauri + PWA strongly; corroborates draft-persistence pain)**:

1. **Fragment counts**: `tauri` 5 mentions across 5,952 msgs (≈0.08%), `desktop app|electron` 17, `mobile` 33, `iphone|android|ipad` 6, `pwa` 6, `browser` 77. **Tauri is invisible to the community. Browser / mobile is 18× more discussed.** VIB-52's DROP-Tauri verdict is independently validated.
2. **`! arch1tect` in `[general/Feature Proposal_ Add Git Actions Button`**: *"Do you guys have any plans or proposal for adding in PWA support? … easier to access the application across all devices … No need to add any other fancy PWA support features (notifications would be a huge huge win, could be easier with the PWA. Havent been able to get the web app notifications to work), just ease of access I think for the minimal effort would be a huge win."* + **`Alex` reply**: *"Not currently planned, what excites you about PWA support?"* — User-requested, not on VK roadmap. HoliChat V1 = PWA-friendly by default = direct answer to a 2-month-old VK ask.
3. **`exuberant_kitten_78101` cross-cited from VIB-189 #28**: composer-draft loss on disconnect. **Direct parallel inside VK**: `[bugs/Copy and paste is not working]` (12 msgs, 5 authors) plus chat-flickering reports. Draft persistence in VK is partial. VIB-189 Amendment 8 (composer draft persistence on disconnect) is the right cut for both cohorts.
4. **`Jacek Tomaszewski` in `[bugs/Claude Code response disappear(flickering)`**: chat content disappears intermittently. Same MsgStore/scratch-persistence class as VIB-52 Area F VIB-30/VIB-42 bug history. HoliChat's standardized draft persistence (VIB-189 Amendment 8 + Area F recommendation) addresses both.
5. **`Brett@Brand.ai` in general**: *"Hey! I'm loving VK. Is there an integrated terminal I'm not seeing? Slightly annoying having to jump to a terminal to run a simple command (e.g. claude forgot to run `pnpm i`)."* + **`j0nas` in general**: *"Vibe Kanban, but as a TUI? 👀 Could be cool to have a todo list of tasks like that."* — Integrated terminal and TUI ask. Neither is on the HoliChat V1 path. Roadmap. (Parity-with-Cline-Kanban argument is weak here — Cline Kanban is web-UI-only too.)
6. **`Iggy` in general**: *"Faster UI - I'm based in Thailand most of the time and have VK running on fairly powerful GCP VMs in Singapore (not too far!), but the speed kills me sometimes 😄 e.g. just clicked on a fairly medium length conversation and it took 23 seconds to load."* — Long-RTT-over-tunnel latency. HoliChat's local-only V1 sidesteps; the V2 codrive path inherits VK's profile.
7. **`Hky` in general**: *"Man i'm trying to fork the project and add local mode right now but even the mere fact that there are two different web servers in one codebase is confusing my coding agent to no end."* — The `local-web/` + `remote-web/` + `web-core/` package split is a *contributor-experience* footgun (matches VIB-52 Area F's `local-web/remote-web/web-core` complexity note). HoliChat extraction should collapse to **one shell** in the standalone repo (already in VIB-166 D-blueprint). Validated.
8. **`Hky` in general**: *"Btw on GitHub action runners my vibe Kanban fork takes 25m+ to compile lol."* — Build-time pain. Rust + heavy crates. HoliChat extraction's CI scaffolding (HCT-10) should explicitly measure cold + warm build times and target <8 min cold for a contributor PR loop.

**Holding + extend**: VIB-52's KEEP-Rust / DROP-Tauri / KEEP-ts-rs / STANDARDIZE-drafts cuts are *all* validated by either silence-where-Tauri-would-be-discussed or direct user asks (PWA, drafts). **Add to HCT-10 (CI scaffolding)**: explicit cold-build-time budget; the `local-web/remote-web/web-core` consolidation must land before the first community PR loop, or community contribution drops.

---

## 4. Resolution of the 8 TBD items from VIB-187

VIB-187 §VIB-187.4 listed 8 questions answerable only with Discord data. Each is answered below with citations.

### TBD 1 — Discord-only requests not yet filed as GitHub issues

**Answer: yes, but the gap is smaller than expected.** The richest Discord-only request clusters are:

- **Integrated terminal pane** (Brett@Brand.ai, j0nas). Not on the GH issue list at the time of VIB-187. Roadmap.
- **Per-branch sandbox / container isolation** (lmoik, gkgoat). Adjacent to GH #2470 (no-git mode) but distinct.
- **Settings/skills portability** (SHAH's `.vibe_kanban/settings.jsonc` proposal; HearmemanAI's MCP+skills+hooks mod). HoliCode-territory.
- **Provider/key fallback** (`xxxx`'s "automatic switching between accounts when quota hit"). Adjacent to GH #3417 but a more general request.
- **Theming / contrast** (Fabio in `[general/Vibe Kanban Cloud]`). Filed in some places but mainly Discord pain.
- **Mobile-specific layout bugs** (Iggy, ogge, marmoure). VK GH issues capture some; Discord captures the *severity* better.

**Suspected categories named in VIB-187 (realtime/multi-user/mobile/cost-transparency) — verdict**:

- Realtime / multi-user — not significant in Discord either. Confirmed minority.
- Mobile-specific bugs — **yes, significant** (33 mentions, multiple distinct cohorts). VIB-189 Amendment 8 is the right cut.
- Agent-cost transparency — **yes, significant** (47 cost/quota/credit mentions; multiple individual cost ladders shared). VIB-189 Amendment 6 is reinforced.

### TBD 2 — Daily-active sentiment over the Bloop shutdown window

**Answer: the audience is declining sharply but with a long tail.** Message-by-month:

- 2025-10: 479 (community founding)
- 2025-11: 244
- 2025-12: 567
- **2026-01: 2,396 (peak; post-launch surge)**
- 2026-02: 1,460 (still strong; pre-shutdown)
- 2026-03: 582 (decline; partial)
- **2026-04: 142 (Bloop shutdown announced 2026-04-10)**
- 2026-05 (partial through 2026-05-18): 82

**Pattern**: the post-shutdown 2026-04 → 2026-05 partial window is ~30 days of trailing engagement at 7–10 msgs/day vs. the peak of 75+ msgs/day. The audience is **not dead** but is **migrating**. The community-maintained successor signal is absent inside Discord (no thread declares "we're moving here," no thread blesses a fork). VIB-187's #3408 ("is this project dead?") GH equivalent in Discord = silence and decline rather than active sentiment.

**Implication**: VIB-186's "weeks not quarters" window is correct. The Discord audience is the migrating audience *right now*, not in 90 days.

### TBD 3 — Competitor mentions in VK's Discord

**Answer (filtered)**:

| Competitor | Raw mentions | Validated (excl. false positives) | Sentiment |
|---|---:|---:|---|
| Claude Code | 226 | 226 | Dominant executor; sentiment positive (when it works) |
| Cursor | 42 | 42 | Adjacent IDE; cited as where users came from |
| Roo (Roo Code) | 89 → ~5 | ~5 | Mostly false positives (`room`, `Roo` as nickname); minor signal |
| Cline | 15 | 15 | Mentioned as alternative; Cline Kanban not visible (consistent with cohort separation per VIB-189) |
| Conductor | 11 | 11 | Mentioned as competitor; user "tried Conductor, wow" cohort |
| Windsurf | 1 | 1 | Negligible |
| Kilo Code | 1 | 1 | Negligible |
| AionUi | 0 | 0 | Below detection |
| ccmanager | 0 | 0 | Below detection |
| Antigravity | 8 | 8 | Google's product; mentioned post-launch |
| Bosun (jaeko44/virtengine) | 5+ | 5+ | **Adjacent to VK; built ON VK** |
| OpenAI Symphony | 4+ | 4+ | Cited as inspiration / contrast in thread #10 |
| Beads (steveyegge/beads) | 3+ | 3+ | TUI tracker; cited by Fabio + others as the *simpler* counterpoint |

**Implication**: Cursor and Claude Code dominate. AionUi / ccmanager / Kilo Code are not yet on the VK community's map. HoliChat's V1 comparison table (HCT-11) should list **Claude Code (the executor), Cursor (the adjacent IDE), Cline Kanban (VIB-189's finding), VK community-maintained, Conductor, AionUi (educate the market), and Bosun (as a sibling-direction reference, NOT a competitor)** — in roughly that order of cohort salience.

### TBD 4 — Roadmap-by-vote / +1 reactions

**Answer: no formal roadmap voting in Discord; informal +1s skew to mobile + remote + executor breadth + per-task cost ceiling.** The Discord export captured 5,952 messages but limited reaction metadata. Informal +1-by-quote-and-agreement patterns:

- Remote access (the `[general/@everyone We just launched: Remote Access]` thread is the most "+1-and-thank-you"-shaped of all 622 threads).
- Mobile responsiveness (multiple voices in the same thread + Iggy + ogge cross-thread).
- OpenCode / Codex multi-model support (top thread #1, plus 7 of top-30 threads).
- Skills / sub-agent orchestration (HearmemanAI's mod, SHAH's settings.jsonc, mickmister's external tool — a *building cohort*, not just a voting cohort).
- Per-task cost ceiling (multiple individual cost stories: Dylan $0.22/min, CarwynNelson $20/day, etc.).

**Implication**: VIB-186 + VIB-189 amendments cover the top informal-vote items. No realignment needed.

### TBD 5 — Successor-handover signal

**Answer: explicitly absent in the Discord corpus. The Bloop team did not bless a fork, did not name successors, did not declare a CTA.** The strongest signals are:

- **`Felipe Rosa ॐ (Namastex)` in general** (pre-shutdown): *"We have a highly active fork of VK … I'd like to touch base with you guys for potential an alliance."* — Pre-shutdown alliance overture; no public follow-up.
- **The Remote Access launch thread (2026-02-28)** mentions VK is "a funded startup" via Louis. Two months later, Bloop sunset.
- **`mickmister` in general** (about the responsible-disclosure process): *"how this responsible disclosure process will continue with the community led future of the project."* No public answer in the corpus.
- **Active community-fork developers** mentioned in the corpus: `domjancik` (VIB-187 finding, parallel to VK Discord-side `Felipe Rosa`), `Hky` (own fork with local mode + Sonnet 4.6 dropdown + `Fork New Workspace` button), `benmarten` (7 features in a fork), `Rupee` (sidebar fork), `Squarehead` (non-technical-knowledge-work fork), `2001zhaozhao/vibe-kanban`. **None of these has been blessed by the Bloop team.**

**Implication**: The "official community-maintained successor" position is *unclaimed* and unlikely to be claimed cleanly. HoliChat's position **must not lean on "we are the blessed successor"** — that vacuum is precisely the opportunity, but it also means **HoliChat should explicitly remain friendly downstream of the VK community-maintained branch in V2** (the "one product, two modes" framing from VIB-186 covers this). Do not adversarially position vs `domjancik` / `Hky` / `benmarten` forks; cite them in HCT-11 as **adjacent community work**.

### TBD 6 — Solo vs team usage ratio

**Answer: solo dominates roughly 10:1 in cohort-tagged top-30 (solo+ind-local+cloud-remote = 15; team = 1).** Plus:

- **`Yassin` in general** (cross-cited): *"I'm not collaborating with anyone. I don't have a team."* — Explicit solo-mode ask.
- **`JukeBoy` in general**: *"I try to set up a vibekanban flow that works for our team … We have 4 Agent Configurations based on OpenCode … Can we hide other agents and configuration that we will not use?"* — Real team usage exists but is overwhelmed by solo signal.
- **`KillDashNine` in general**: *"We might consider using the cloud for our team at work (2-3 users) but it isn't totally clear if billing is based on the company's overall GitHub org size or not."* — Team usage is gated by *VK Cloud's billing model*, not by VK's product fit. Bloop sunset eliminates this barrier; the team-use audience is now an open question.
- **VK Cloud team-onboarding pain** (`Jacek Tomaszewski`, `Fabio`, the `New Feature?` thread on chained tasks) skews to *solo-with-multi-project* rather than *team-collaborating-on-one-project*.

**Implication**: VIB-186's "V1 = solo, V2 = team" split is **strongly validated by cohort ratio**. V2 should retain the "VK live co-drive" framing for *teams that already use VK*; do not over-invest in a HoliChat-native team mode for V1.

### TBD 7 — `claude -p` June-15 reaction depth

**Answer: not yet visible in the Discord corpus.** The Discord export covers through 2026-05-18; the GH issue #3417 (VIB-187 finding #1) was filed 2026-05-16, only 2 days before the export. **The Discord has zero post-2026-05-16 follow-up on the credit-pool change.** This is consistent with the overall 2026-05 message-count decline (82 msgs) — the audience that would have reacted is no longer concentrated in this Discord; they've already migrated.

**Implication**: The June-15 trigger is real (VIB-187 confirmed) and likely *amplifies* OpenCode/Codex/alternative-executor demand among the post-Bloop audience. **VIB-189 Amendment 5 (OpenAI-compatible local-endpoint adapter as V1 MVP) is reinforced**, even though the VK Discord couldn't independently validate the trigger.

### TBD 8 — Self-hosting setup pain catalogue

**Answer: rich and structured.** The corpus catalogues at least these distinct failure modes, each with citations:

- **Auth coupling to Google/GitHub blocks corporate users** (`fox` in `[general/Vibe Kanban Cloud]`).
- **Docker compose lacks turnkey self-host scaffold** (`gabe` referencing `crates/remote/docker-compose.yml`: *"You can remove some of the environment variables, e.g. (STRIPE\_). I can't guarantee that everything will run super smoothly right now."*).
- **Migration breaks; manual SQLite required** (`AcridJoe`: *"Are you comfortable editing your sqlite db?"* — Louis's response).
- **Preview URLs broken behind tunnels** (`LaunchThat.App`: *"preview urls are saying localhost:3000 and 'failed to connect'. I dug into the code and it doesn't seem like it will work without a fork."* + a separate `[bugs/Impossible to see the preview when self-hosted]` thread).
- **Cloud-remote auth flow + headless / no-browser machines** (`Louis` in `[general/@everyone We just launched: Remote Access]`: *"This is improving the experience of running VK on a VPS or some dedicated box, where you might not have a GUI/browser. Need to improve config and login."*).
- **Frontend / backend split confuses contributors** (`Hky`: *"the mere fact that there are two different web servers in one codebase is confusing my coding agent to no end"*).
- **Compile times on CI runners** (`Hky`: *"Btw on GitHub action runners my vibe Kanban fork takes 25m+ to compile lol"*).
- **VK client-build configuration coupling** (`Stratus`: *"You can also self-host the sync service to manage the auth yourself via your own GitHub app (if you just self-host the frontend and backend it still uses the cloud sync service)"*).

**Implication**: HoliChat V1's "Bun + Hono + assistant-ui + JSONL state, single binary, no auth, local-only" is the **clean answer to every entry on this list**. The HCT-3 acceptance criteria should reference this catalogue: HoliChat is what self-hosting VK *should have been*. Avoid recreating any of these failure modes.

---

## 5. Cross-cutting findings (not VIB-52-area-shaped)

Three findings that don't map cleanly to a single area but matter for MVP positioning.

### 5.1 — The HoliCode-style declarative-config + skill-orchestrator wedge is community-validated

Three independent threads converge on the same shape:

- **SHAH's `.vibe_kanban/settings.jsonc`** (full config with `dev_script`, `setup_script`, `fallback_models`, `auto_pr`, `auto_merge`, `cleanup_script` that invokes the next workspace via VK MCP).
- **HearmemanAI's mod** (multi-agent orchestration + Claude Code skill + hooks for sub-agent comments on tickets).
- **mickmister's external tool** (cross-communication between agents, named roles like `code-reviewer-1`, ad-hoc workflows like "iterate with code-reviewer on two review back-and-forth reviews").

These three users are *independently rebuilding HoliCode's dispatch protocol on top of VK*. The pattern is real, the cohort is small but high-conviction, and the existence of three implementations means **this is a moat not a feature**. HoliChat V1 inherits HoliCode skills and dispatch protocol natively; **HCT-11 (README positioning) should make the skills + agent-session-protocol layer a headline differentiator**, framed as "drop-in HoliCode framework support" rather than "we have skills."

### 5.2 — The "VK community-maintained fork ecosystem" is real but fragmented

Discord-side fork mentions (deduplicated):

- `Felipe Rosa ॐ (Namastex)` — active alternate fork, alliance overture.
- `Hky` — local-mode + Sonnet 4.6 + Fork New Workspace button, repo at `2001zhaozhao/vibe-kanban`.
- `benmarten/vibe-kanban` — 7-feature branch (dev-server settings, bulk-delete, PR chips, default-branch config, auto-retry, GH-Issues import, favicon).
- `Rupee` — Linear-style sidebar fork.
- `Squarehead` — non-technical-knowledge-work fork.
- `Felipe Rosa` cohort uses VK executors for serverless agent runs (cited above).
- `domjancik` (VIB-187 finding) — starter + bloop-migration repos.
- `AndyDorff/openboard` (VIB-187 finding) — rebranded VK.
- `kdlbs/kandev` (VIB-187 finding) — Claude-CLI-mode variant.

**Implication**: there are **≥9 active community forks**, none consolidated. The opportunity for HoliChat is not to absorb them — they're fragmented because each maintainer is solving a slightly different problem. The opportunity is to **be the chat-surface upgrade that any of them can adopt** (V2 codrive mode + holichat-mcp). **Add to HCT-13/14 (V2 polish) acceptance criteria: confirm the V2 onboarding doc explicitly works with at least one community fork's data shape, not just upstream `BloopAI/vibe-kanban`.**

### 5.3 — Cost-and-quota anxiety is a category-level top-3 user concern

Aggregated cost/quota/credit/spend signal:

- **Dylan**: *"When I drive VK hard I've seen token consumption higher than 15k tokens/minute. Which is like… US$0.22/minute ish."*
- **CarwynNelson**: *"I've ended up spending about $20 a day doing that … I have a CC $20 subscription but with opus the rate limits run out too quickly."*
- **Evilebob**: *"how are you getting the most bang for your buck?"*
- **mickmister**: *"Max $100 (I say expecting judgment of code throughput)."*
- **ShagBuddy**: *"I jumped on the zai coding plan special. $45 for the first quarter."*
- **`xxxx` (cited TBD-1)**: *"Does Vibe Kanban support (or plan to support) automatic switching between API keys/accounts/providers when a usage limit/rate quota is hit?"*
- **Implicit class**: the `--dangerously-skip-permissions` discussion (mickmister, charles, Britannio) + acrobat3's "Claude is merging without my permission" reflect *agent-cost-without-consent* fears.

**Implication**: VIB-189 Amendment 6 (per-task cost ceiling + spend-since-last-checkpoint header) holds. **Add scope: spend-by-executor breakdown** to the cost surface (per VIB-189 + this evidence), because cost anxiety is multi-executor and per-task ceiling alone doesn't answer "where did my $20 go yesterday across opencode + claude + codex?"

---

## 6. Final unified MVP cut (diff vs VIB-186 + VIB-187 + VIB-189)

**Bottom line: VIB-186 + VIB-187 + VIB-189 hold.** No structural changes. Three refinements to existing amendments, all sourced from VK Discord evidence and all sub-1-dev-day:

### Refinement A (to Amendment 3, opt-in worktree) — performance discipline

**Source**: SysSwing's 20s-load-from-30GB-data-folder thread + Iggy's 30GB-worktrees + Topachi's unrecoverable corruption. **Action**: HCT-8 (opt-in worktree composer toggle) acceptance criteria add: *"HoliChat does not scan files outside the git tree on either worktree path (default-branch or opt-in-worktree); large gitignored asset folders must not affect chat-pane responsiveness."* Engineering test: place 10GB of dummy files in repo's `data/` gitignored folder; verify chat-load < 1s. Cost: 0 marginal days (it's an acceptance criterion, not new work).

### Refinement B (to Amendment 5, OpenAI-compatible local-endpoint adapter) — executor-quality tier doc

**Source**: pejlej's Copilot CLI regression + ArifBadsha's OpenCode profile confusion + visionik's "how do I add an executor?". **Action**: HCT-4 (Pluggable Executor) acceptance criteria add: *"Adapter quality tier (Stable / Experimental / Community) is surfaced in the model/agent picker UI, and documented in the executor-contract doc."* Cost: 0.5 day (doc + small UI surface).

### Refinement C (to Amendment 6, per-task cost ceiling) — multi-executor spend breakdown

**Source**: §5.3 cost evidence. **Action**: HCT-8b (Cost ceiling + spend surface) acceptance criteria add: *"Spend tally is recorded per-executor (Claude / Codex / OpenAI-compat-local) and surfaced in a 'today's spend' header item, settable to off."* Cost: 0.5 day (one extra struct field + one extra header).

### New small follow-on issue (post-MVP, defer)

**HCT-7c — VK live-codrive compatibility validation with at least one community fork**. Source: §5.2. Don't ship V2 onboarding without verifying it works against, e.g., `benmarten/vibe-kanban` or `domjancik/vibe-kanban-starter`'s data shape. Size: S.

### Updated V1 budget (post all refinements)

| Source | Days |
|---|---|
| VIB-186 base estimate | 11–12 |
| VIB-187 Amendment 3 (promote opt-in worktree) | +1–2 |
| VIB-189 Amendment 5 (OpenAI-compat local adapter) | +1 |
| VIB-189 Amendment 6 (cost ceiling) | +1 |
| VIB-189 Amendment 7 (env-var auth) | +0.5 |
| VIB-189 Amendment 8 (draft + mobile polish) | +0.5 |
| VIB-189 Amendment 9 (README positioning) | +0.5 |
| **VIB-190 Refinement A** (perf discipline acceptance) | +0 (criterion only) |
| **VIB-190 Refinement B** (adapter-tier doc + small UI) | +0.5 |
| **VIB-190 Refinement C** (per-executor spend breakdown) | +0.5 |
| **Total V1 MVP** | **~17–19 dev-days** |

Still inside 4 calendar weeks of solo dev-time post-extraction. All refinements are *additive on the issue-acceptance-criteria*, not new issues.

### Comparison-table additions (for HCT-11)

Add three columns to the VIB-186 Appendix A / VIB-189 §6.4 table:

- **"Working-tree scan policy"**: HoliChat V1 = *gitignore-respected, no out-of-tree scan*; VK = *scans the project tree* (per SysSwing).
- **"Adapter quality tier"**: HoliChat V1 = *Stable / Experimental / Community tier surfaced*; VK = *implicit*; Cline Kanban = *implicit*.
- **"Per-executor spend breakdown"**: HoliChat V1 = *yes (today/checkpoint)*; VK = *no*; Cline = *quota-exceeded message only*.

### Confirmed-without-amendment (still validated by VK Discord)

VIB-186 + VIB-187 + VIB-189 cuts that VIB-190 signal **reinforces, doesn't change**:

- **Drop the board** — Yassin, Paul, sathish316 (three independent insider voices).
- **Session = unit** — Steph ("fork a chat"), 30 wishlist items skew session-level not tracker-level.
- **Default = no worktree, opt-in worktree as V1 fast-follow** — Topachi (51-msg unrecoverable corruption), acrobat3, Iggy, lmoik, gkgoat.
- **`gh` deep-link for PR flow** — fork-population already builds their own MCP PR tools; default doesn't need to be heavyweight.
- **Local-only by default with JSONL state** — fox (corporate auth block), self-host fragment 68 vs. multi-user 6, the entire §4.TBD-8 self-host pain catalogue.
- **Migration as launch headline** — Bloop sunset = "the official community-maintained successor" position is unclaimed (§4.TBD-5).
- **One product, two modes (V1 local + V2 VK-codrive)** — Felipe Rosa / Namastex alliance overture + Stratus / CydeSwype / Taiylor's existing tunnel patterns prove the V2 audience exists *and* uses VK locally.
- **HoliChat-MCP Phase 1** — mickmister + HearmemanAI + SHAH demonstrate the demand without HoliChat shipping anything.

---

## 7. Privacy-scrub checklist (for HCT-3 transplant)

When transplanting sibling spike docs (`spike-oss-mvp-scope.md`, `spike-vk-chat-replacement.md`, `spike-holichat-mcp-decision.md`, `spike-a2a-coordination-design.md`, `spike-vk-session-import.md`, `spike-state-store-analysis.md`, `spike-cline-community-deep-dive.md`, and this doc) into the public `holagence/holichat` repo, scrub:

### 7.1 — Orchestrator's identity & posts (highest priority)

The orchestrator (`Szymon Stasik` on this fork, GitHub `ciekawy`, Discord handle `Szymon`) authored **142 messages in this corpus** (rank #3 by message count, after VK team members Louis and Solomon). These are technical-investigation-grade signal that informed several spike findings, **but the messages also contain identifying business / vault references** that must not appear in public form. Specific items to remove or anonymize:

- **File: this spike (`spike-vk-discord-content-synthesis.md`)** — every instance of "Szymon" attribution must be removed before public commit. (Currently no direct quote of `Szymon` is cited as evidence anywhere in this spike — by design — but the author histogram in §1 names him; replace with "a power-user posting under handle X" if surfaced, or omit entirely.)
- **GitHub PR references in Szymon's posts**: PR #2709 (simple_id/tags/priorities), PR #2889 (PWA support), GH compare branch `ciekawy:vibe-kanban:fix-remote`. These PRs are public on `BloopAI/vibe-kanban` so the *fact* of the PRs being open is not sensitive, but **the chain "Szymon → these PRs → ciekawy GH org → this fork → HoliChat" reveals the spike-author's identity**. Best policy: do not cite these PRs in HoliChat-public content.
- **"HOL-1" simple_id reference** in `Szymon`'s post about the VK DB constraint — `HOL-` is the orchestrator's HoliCode project prefix. Do not surface in public docs.
- **Mentions of Coder, dokploy, Traefik in `Szymon`'s posts** as a stack — these reveal the orchestrator's specific self-host topology. The dokploy and Coder mentions are sensitive *as a combined signal*, not individually. Do not cite.
- **Direct quote candidates from `Szymon` that should NOT migrate to public spikes** (concrete `[thread] author:` lines from this corpus):
  - `[general/Vibe Kanban Cloud channel]` — Szymon: *"As per the latest announcement sad to hear the company is winding down, I'll be happy to contribute on the community contribution side and maybe some more. I'm happy to speak more because I built a pretty interesting stack much further than just Vibe Kanban. I'm using Coder as a platform where I can spin up multiple cloud-based Vibe Kanban coding environments for the team."*
  - `[general/I observe lags …]` — Szymon: *"actually I am using dokploy/traefic and also coder.com for remote VK env"*
  - `[general/is there a chance for dummy_always]` — Szymon: *"sharing just for reference, required changes allowed me to run VK remote on dokploy (now I am combining this also with Coder)."* (PR diff link follows.)
  - `[general/there is some proxy added for VK preview]` — Szymon: *"oh, remote is actually the best use of VK! I do use Coder to easily spin up preconfigured agentic dev envs."*
  - `[general/Vibe Kanban - Channels - general]` — Szymon: *"> The simple_id uniqueness constraint is UNIQUE(project_id, issue_number) — so the DB allows HOL-1 in both projects simultaneously."*
  - Author histogram references in this spike's §1 (line: "Szymon 142"). Replace with anonymized count or drop the per-name detail.

### 7.2 — Other identifying community references that are NOT load-bearing for this spike's findings

These appear elsewhere in sibling spikes (esp. VIB-186, VIB-187, VIB-189) or in this spike's evidence citations. They are **public Discord identities and their public products/repos**, but the orchestrator may decide to anonymize them in public form to avoid implying endorsement or singling out individuals:

- `jaeko44 / virtengine / Bosun` (jaeko44/virtengine published `bosun` and `codex-monitor` publicly — citation is non-sensitive but does *advertise* a competitor-adjacent product).
- `Felipe Rosa ॐ / Namastex` (publicly posted alliance overture in Discord — citation is non-sensitive).
- `HearmemanAI` (publicly described their VK-modification with sub-agent orchestration + skill + hooks — non-sensitive).
- `mickmister` (publicly building the `code-reviewer` tool integrating with VK undocumented API — non-sensitive; he also asked publicly about responsible-disclosure transition).
- `CydeSwype / vk-bridge` (public GH repo `github.com/CydeSwype/vk-bridge` — citation non-sensitive).
- `SHAH` (settings.jsonc proposal posted publicly — non-sensitive).
- `Hky / 2001zhaozhao/vibe-kanban` (fork repo URL is public — non-sensitive).
- `benmarten/vibe-kanban` (fork repo URL is public — non-sensitive).
- `domjancik/vibe-kanban` and `domjancik/vibe-kanban-bloop-migration` and `domjancik/vibe-kanban-starter` (already cited in VIB-187 — non-sensitive).

**Recommendation**: keep first names / handles for *concrete-quote* citations because that's how Discord ToS-respecting research summaries work, but **drop GitHub URL deep-links into specific PRs** in the public form (the URLs lead back to identity correlation through commit histories). Keep org-level repo URLs.

### 7.3 — Sibling-spike scrub list (concrete file:line callouts)

When transplanting sibling spikes, scrub these specific spots (verified against current `spec-vk-…md` files in this worktree's `.holicode/specs/agent-shell/`):

- **`spike-oss-mvp-scope.md` §11 question 8** ("VK community-maintained relationship … friendly downstream … one product, two modes") — discusses HoliChat's relationship to VK; **re-frame in public form to remove the implicit hierarchy** ("VK is the prior; HoliChat is a chat-surface descendant" rather than "we are friendly downstream").
- **`spike-oss-mvp-scope.md` § Appendix B and §VIB-187 Appendix C** ("A2A handoff context") — reveal session IDs and orchestrator dispatch invocation IDs. **Remove entirely** in public form (these are HoliCode framework internals, not user-visible content).
- **`spike-vk-session-import.md`** — any references to "import 756 VK sessions" — verify the numeric details don't trace back to a specific user's session count.
- **`spike-holichat-mcp-decision.md`** §5 / §6 / §7 — VIB-167 §5.5 references about backend-unreachable errors etc. — internal; safe to publish.
- **`spike-state-store-analysis.md`** (VIB-177) — verify no SQLite path references include user-specific paths.
- **`spike-a2a-coordination-design.md`** — already public-shape; verify no specific session IDs.
- **`spike-cline-community-deep-dive.md` §11 Appendix A and Appendix B** ("A2A handoff context") + the `.holicode/data/cline-discord-export/` references — same as above; **remove the A2A appendix in public form**; keep the external-reference list (cline-side GH issues are public).
- **`spike-vk-chat-replacement.md` §3 "live runtime data path"** — references specific VK file paths that are upstream-public (BloopAI/vibe-kanban). Safe.
- **This spike (`spike-vk-discord-content-synthesis.md`)** —
  - **§1 author histogram** (line listing top authors including "Szymon 142") — replace with anonymized framing ("top community voice posted 100+ messages") or drop.
  - **§7 above** (this section) — the explicit listing of orchestrator-quote candidates is itself sensitive. In public form, replace §7 with a single sentence: *"A privacy-scrub pass was performed against the source spike; details are not published."*
  - **§5.2 fork list** — the listing names ~9 community forks. Public form: keep the count + character of the population, drop the specific handle list (or keep only the ones that are *also* mentioned in VIB-187's already-public list).
  - **Header metadata table** ("Branch: vk/78ab-vib-190-vk-disco") — branch names trace back to specific HoliCode workspace dispatches. Public form: drop or generalize.

### 7.4 — Generic scrub rules (apply to every transplanted doc)

- Replace all "VIB-NNN" issue references with "[issue ref]" or keep only the ones that map to a *also-public* `holagence/holichat` issue (HCT-N) after re-numbering.
- Remove all `.claude/skills/` / `.holicode/skills/` / `.holicode/specs/` path references (HoliCode-framework internal).
- Remove all `A2A invocation` / `session_id` / `callback_session_id` lines.
- Remove worktree paths (`/var/tmp/vibe-kanban/worktrees/…`).
- Remove `mcp__vibe_kanban__*` tool name references (HoliCode-framework internal).
- Keep cited GitHub issue/PR URLs that are on `BloopAI/vibe-kanban` (these are upstream-public).
- Keep external references (Anthropic / Cline / Conductor / etc.).

---

## 8. Image / attachment notes

**Scale**: `vk-discord-export/general/attachments/` contains **1,610 files (~790 MB)**; `vk-discord-export/bugs/attachments/` contains **206 files (~46 MB)**. Total ~1,816 attachments / ~836 MB. Most are PNG screenshots of VK UI states, error logs, or terminal output. A handful are screen recordings (Loom links pasted as URL — not downloaded) and one is a `.gif`. No video files were re-downloaded by this spike; all signal in attachments was either inferable from the surrounding text or unnecessary for the cited findings.

**No attachments were opened** during this analysis. The cost/benefit was unfavorable for the time-box: each cited claim above is supported by text content adjacent to its attachment(s), and the attachments are duplicative of the textual error or workflow that the user was reporting. The top-attachment threads and what their attachments contain (inferred from adjacent text):

| Top-attachment thread | # att. | Attachment character (inferred) |
|---|---:|---|
| #1 OpenCode executor error (16 attachments) | 16 | Screenshots of model selector, error dialog, config page, terminal output. Each citation in §3.A from this thread is supported by text alone. |
| #11 "Thread" (Copilot CLI codegen-not-applied, 11 attachments) | 11 | Screenshots labelled `image.png` + one `fiximage.png`. Inferred: empty `git diff` output, VK chat showing "completed" status, worktree file listing. Citations above don't depend on visual content. |
| #7 "I'm not an opencode user so would be" (10 attachments) | 10 | OpenCode model selector + agent config + error states. Same pattern. |
| #22 "I get this when I tried with my current" (9 attachments) | 9 | Auth flow screenshots; inferred from text "Have you tried logging in?" |
| #1, #7, #8 "Hi, I just installed Vibe Kanban" (~7 each) | 7 | First-run setup, processes list, network tab. Adjacent text contains the diagnostic. |

**Recommendation for future analysts**: if a single attachment turns out to be the load-bearing source of a claim (e.g., a leaked secret in a screenshot, or a UI flow not described in words), surface and inspect it specifically. Bulk image inspection has diminishing returns here. **If a transplant of evidence requires opening images, prefer text-only paraphrase + cite the screenshot filename only — do not copy the image itself into HoliChat-public form** (Discord ToS + user-image-rights).

---

## 9. References

### Internal (HoliCode-framework, this fork)

- `.holicode/specs/agent-shell/spike-oss-mvp-scope.md` (VIB-186 + VIB-187 appendix)
- `.holicode/specs/agent-shell/spike-cline-community-deep-dive.md` (VIB-189; not on this branch — read via `git show origin/feature/agent-shell-poc:…`)
- `.holicode/specs/agent-shell/spike-vk-chat-replacement.md` (VIB-160)
- `.holicode/specs/agent-shell/spike-holichat-mcp-decision.md` (VIB-167)
- `.holicode/specs/agent-shell/spike-a2a-coordination-design.md` (VIB-168)
- `.holicode/specs/agent-shell/spike-state-store-analysis.md` (VIB-177)
- `.holicode/specs/agent-shell/spike-vk-session-import.md`
- `docs/research/area-{a..f}-*.md` (VIB-52 canonical decomposition; 6 reports, ~133 KB)
- `docs/research/chat-shell-deep-research-report.md` + `chat-rendering-layer-spike.md`
- `.holicode/docs/discord-chat-export-recipe.md` (VIB-188)
- `.claude/skills/agent-session-protocol/SKILL.md`

### External (cited in evidence)

- [Goodbye bloop](https://www.vibekanban.com/blog/shutdown)
- [BloopAI/vibe-kanban#2300](https://github.com/BloopAI/vibe-kanban/issues/2300) (UI/UX critique)
- [BloopAI/vibe-kanban#2813](https://github.com/BloopAI/vibe-kanban/discussions/2813) (issue-level chat)
- [BloopAI/vibe-kanban#3416](https://github.com/BloopAI/vibe-kanban/discussions/3416) (biggest ask)
- [BloopAI/vibe-kanban#3417](https://github.com/BloopAI/vibe-kanban/issues/3417) (claude -p credit pool change)
- [anthropics/claude-code#46444](https://github.com/anthropics/claude-code/issues/46444) (auto-worktree wiped uncommitted work)
- [Conductor build](https://www.conductor.build/) — competitor (per VIB-186/VIB-189)
- [`cline/kanban`](https://github.com/cline/kanban) — competitor (per VIB-189)
- [`dankhole/quarterdeck`](https://github.com/dankhole/quarterdeck) — Cline Kanban local-first fork (per VIB-189)
- [`benmarten/vibe-kanban`](https://github.com/benmarten/vibe-kanban) — VK community fork (cited in §5.2)
- [`steveyegge/beads`](https://github.com/steveyegge/beads) — TUI tracker referenced by Fabio
- AG-UI, CopilotKit, assistant-ui — see VIB-52 Area D references

### Raw export (gitignored, NOT committed)

- `.holicode/data/vk-discord-export/general/` (537 thread JSONs + attachments, in orchestrator's worktree `/var/tmp/vibe-kanban/worktrees/5ec9-vib-107-agent-sh/…`)
- `.holicode/data/vk-discord-export/bugs/` (87 thread JSONs + attachments, same path)
- `.holicode/data/vk-discord-export-work/` (this spike's working artefacts: `threads-meta.jsonl`, `top-threads.json`, `top-threads-flat/*.txt`, `all-msgs.txt`)

---

## 10. Bottom line

**VIB-186 + VIB-187 + VIB-189 hold.** This spike adds three small **refinements** (A: working-tree-scan policy as acceptance criterion; B: adapter quality tier surfaced in UI + docs; C: per-executor spend breakdown in cost surface) and one **post-MVP follow-on** (HCT-7c: VK live-codrive compatibility validation against ≥1 community fork). Total budget impact: **+1 dev-day on top of VIB-189's 16–18 days = ~17–19 dev-days for V1 MVP**. Still inside the 4-week solo-dev calendar window post-extraction.

**The most validating finding**: three independent power users in the VK Discord (HearmemanAI, SHAH, mickmister) are *independently rebuilding HoliCode-style declarative-config + skill-orchestrator layers on top of VK*. The HoliCode framework's bet — that the chat surface + dispatch protocol + skill orchestration are the load-bearing wedge — is corroborated by VK users themselves, without ever having heard of HoliCode. This is the single most important strategic signal in the corpus.

**The most actionable finding**: VIB-186 V1's "drop the board, opt-in worktree, session = unit, local-only" cut is **dramatically validated**. Yassin's solo-mode plea + Paul's "loved it 3 days ago" + sathish316's "simplicity is gone" + Topachi's 51-msg unrecoverable corruption + Iggy's 30GB worktrees + SysSwing's 20s-load-from-data-folder + the entire self-host pain catalogue (§4.TBD-8) all point the same way. **HoliChat is what the post-Bloop VK audience explicitly asked for, written down across hundreds of Discord messages over six months.**

**Confidence**:
- **High** for V1 cut — three rounds of community-signal validation (VIB-186 external research + VIB-187 GH + VIB-189 Cline Discord + this VK Discord) all converge.
- **High** for the "don't compete on the board" stance — VIB-52 said REPLACE-WITH-PLANE, VIB-186 said DROP-THE-BOARD; the VK Discord has 0 mentions of Plane.so and 3 independent "the board got complicated, give us back simple" voices.
- **High** for the HoliCode-skills-as-differentiator wedge — three independent users are rebuilding it. The market is there.
- **Medium-high** for the V2 codrive path — Felipe Rosa's alliance overture + the ≥9 community fork population mean there's a real V2 audience, but it's *fragmented* and may consume more onboarding-doc work than VIB-186 estimated.

**One-line summary for callback**: *VIB-186 + VIB-187 + VIB-189 hold. +3 refinements (working-tree-scan acceptance, adapter-tier UI, per-executor spend breakdown). VK Discord adds 3 independent insider voices (Yassin, Paul, sathish316) validating "drop the board, session=unit." HearmemanAI + SHAH + mickmister independently rebuilt HoliCode-style declarative-config + skill-orchestrator on top of VK — strongest strategic signal in the corpus. Privacy-scrub: orchestrator's 142 Szymon-posts must not migrate to public form.*

---

## Appendix A — A2A handoff context (internal; remove on public transplant)

Dispatched from session `9192e00c-2b14-4cb6-8f97-eb424647bff7` via A2A invocation `2026-05-18T18:25:00Z-vib190`. On completion this session sends a callback with `intent: callback`, `status: complete`, `max_hops: 0`, summarising PR URL + threads-deep-read (10 full + ~15 partial of top-30 + ~15 long-tail samples) + attachments inspected (0; filename + adjacent-text catalogue per §8) + VIB-52 area verdicts (all 6 areas validated; no contradictions) + 8 TBD-from-VIB-187 resolved (all 8) + privacy-scrub items found (§7.1–7.4) + MVP cut diff (3 refinements, 1 follow-on) + methodology adaptations (§1 layers + power-law observation).
