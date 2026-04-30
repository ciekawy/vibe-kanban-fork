# Area C — Agentic Runtime Environment: Research Report

Date: 2026-04-30
Scope: Vibe Kanban (VK) Area C of 6. Worktree lifecycle, git integration,
preview launching, terminal access, setup/cleanup/dev scripts, isolation.

## 1. Executive Summary

- VK's runtime today is a *local-only*, worktree-scoped sandbox with rich
  git/diff/preview/terminal features. The git layer (libgit2 + CLI) and
  diff/preview-proxy crates are durable, differentiated assets that should
  stay in VK.
- The wider ecosystem has converged on the **devcontainer.json** spec as
  the lingua franca of "agentic runtime envs" (Coder, DevPod, GitHub
  Codespaces, Gitpod/Ona, Daytona). VK's per-project setup/cleanup/dev
  scripts are a divergent, weaker subset of that.
- **Coder is the right delegation target** for users who already operate
  it: AGPL-3.0, Terraform-defined templates, sub-agent model that already
  spins up dev containers, REST API for programmatic create/stop, sub-100ms
  preview routing via Coder's wildcard host. It maps cleanly onto VK's
  "task = ephemeral isolated env" mental model.
- **Dokploy is orthogonal**: it's a Vercel/Heroku-style PaaS for
  long-running services, not for ephemeral per-task runtimes. Useful for
  hosting VK *itself* and possibly publishing PR-preview deploys, but not
  a substitute for worktree management.
- Recommended verdict: **SPLIT-RESPONSIBILITIES**. Keep VK's git/diff/
  preview-proxy core; introduce a `RuntimeProvider` trait so the runtime
  can be `local-worktree` (today), `coder` (delegate), `devcontainer`
  (local Docker), or `daytona` (cloud sandboxes). VIB-15 (Emdash SSH
  bridge) becomes one provider among several.

## 2. VK's Current Implementation Summary

Source: `crates/worktree-manager/`, `crates/git/`, `crates/preview-proxy/`,
`crates/local-deployment/`, `crates/executors/`.

- **Worktree mgmt**: `WorktreeManager` (Rust, async) owns creation,
  branch wiring, cleanup, and a global mutex map keyed by repo path to
  serialize worktree creation. Uses `git2` + git CLI fallback.
- **Git ops**: `GitService` wraps `git2-rs` for diff, hunks, branch ops,
  with `cli::GitCli` for operations libgit2 doesn't cover well.
- **Preview proxy**: `crates/preview-proxy` injects an instrumentation
  bundle (`bippy_bundle.js`, `eruda_init.js`, click-to-component) into the
  user's dev server response — this is a non-trivial, VK-specific feature.
- **Lifecycle hooks**: per-project setup, cleanup, dev-server scripts,
  surfaced in the kanban UI.
- **Terminal**: PTY exposed over WebSocket to xterm.js (standard pattern).
- **Isolation**: only worktree-level. No containerization. Port collisions
  on dev servers are mitigated by per-task port assignment, not namespaces.

Strengths: deep git integration, preview instrumentation, fast
(no-container) inner loop. Weaknesses: zero process isolation, dev-server
port management is brittle, "remote VK" use cases (VIB-28, issue #344) are
awkward because the iframe needs a routable URL.

## 3. Alternatives Matrix

| Name | License | Type | Hosting | Isolation | Last commit | URL |
|------|---------|------|---------|-----------|-------------|-----|
| Coder | AGPL-3.0 (+ enterprise) | Cloud Dev Env platform | Self-host (k8s/VM/Docker) | Container/VM/Pod via Terraform | 2026-04 (v2.31.10) | https://github.com/coder/coder |
| Daytona | AGPL-3.0 | Sandbox runtime for AI code | Self-host (Docker Compose, k8s) or SaaS | Container "full computer" with kernel/FS/net | active 2026-04 | https://github.com/daytonaio/daytona |
| DevPod | MPL-2.0 | Client-only devcontainer launcher | Local CLI; any backend | Per devcontainer (Docker/k8s/VM) | active 2026-03 | https://github.com/loft-sh/devpod |
| Gitpod / Ona Flex | AGPL-3.0 (older OSS) / proprietary (Flex) | CDE | Flex: AWS-only self-host | Container | Flex 2026; classic deprecated 2025-10 | https://github.com/gitpod-io/gitpod |
| Hocus | MIT | Self-host CDE (Firecracker) | Self-host | microVM | discontinued 2024 | https://github.com/hocus-dev/hocus |
| devcontainers spec | MIT | Spec + CLI | n/a | n/a (defines it) | active | https://github.com/devcontainers/spec |
| Envbuilder (Coder) | AGPL-3.0 | devcontainer.json builder | Embedded in Coder | Container | active | https://github.com/coder/envbuilder |
| E2B | Apache-2.0 | AI sandbox SDK | SaaS; self-host via Terraform/Nomad | Firecracker microVM | active 2026 | https://github.com/e2b-dev/E2B |
| Microsandbox | Apache-2.0 | Single-binary microVM sandbox | Self-host | microVM | active | https://github.com/microsandbox/microsandbox |
| Beam | AGPL-3.0 | Ephemeral container runtime | Self-host | Docker container | active | https://github.com/beam-cloud/beta9 |
| Dokploy | Apache-2.0 (+ proprietary parts) | PaaS (Vercel-like) | Self-host (Docker Swarm) | Container | 2026-04 (v0.29.2) | https://github.com/Dokploy/dokploy |
| Container-Use (Dagger) | Apache-2.0 | Worktree+container per agent | Local | Container per worktree | active | https://github.com/dagger/container-use |
| Worktrunk | MIT | Rust CLI for parallel-agent worktrees | Local | Worktree only | active 2026 | https://github.com/max-sixty/worktrunk |

## 4. Coder Integration Deep-Dive

The user already runs Coder. The question is whether VK can stop being a
runtime and become an *orchestrator on top of Coder*.

**Mental-model fit**: Coder's primitives map almost 1:1 to VK's runtime.

| VK concept | Coder primitive |
|------------|----------------|
| Project | Coder template (Terraform) |
| Task / session | Coder Task → Workspace (auto-create per task) |
| Worktree dir | The workspace's filesystem (or a sub-agent dev container) |
| Setup script | `coder_script` resource / devcontainer `postCreateCommand` |
| Dev server | `coder_app` resource, exposed via wildcard subdomain |
| Terminal | Coder's built-in web terminal (xterm.js + agent PTY) |
| Cleanup | Coder workspace stop/delete |
| Process isolation | Container or VM per workspace, kernel-level (Coder Tasks each get their own workspace build) |

**What Coder already gives you for free**:

- Terraform-defined templates (versionable, reviewable).
- AI agent integration via MCP-aware modules; agents like Claude Code,
  Goose, Aider have first-class templates.
- Sub-agent model where each devcontainer in a workspace appears as its
  own agent with its own apps/terminal. This *is* the "1 task = 1
  isolated env with terminal + apps" pattern VK is implementing manually.
- Wildcard hostname routing (`*.coder.example.com`) for `coder_app`
  ports — solves preview-iframe-from-remote-VK (VIB-28) for free.
- Idle-shutdown, persistent-vs-ephemeral resource separation via
  Terraform `count`/lifecycle.
- REST API + CLI to create/stop workspaces and read agent status.

**What VK would need to keep doing even if delegating to Coder**:

- The kanban UI, task model, executor selection (Claude Code, Codex,
  Cursor, etc.).
- Prompt routing, log normalization, follow-up message handling.
- Diff/review UI — Coder doesn't review code, it just runs envs.
- The preview-proxy instrumentation bundle (devtools, click-to-component)
  — this is VK-unique and useful even when the dev server runs in Coder;
  VK becomes a smart proxy in front of the `coder_app` URL.
- Multi-agent orchestration on the *same* repo; Coder treats each
  workspace as a self-contained unit, so VK's coordinator/dispatcher
  layer is still needed.

**Integration shape (recommended)**:

1. New crate `runtime-coder` implementing a `RuntimeProvider` trait
   (create, exec, stream-logs, expose-port, terminate).
2. Translate VK setup/cleanup/dev scripts into a generated `coder_script`
   block on a parametric template, OR require the user to provide a
   `devcontainer.json` and let envbuilder do it.
3. Use the Coder REST API with a session token; map `task_id ↔
   workspace_name`.
4. Pipe the executor's stdin/stdout through Coder's agent SSH (or the
   reverse-tunnel WebSocket) instead of a local PTY.
5. For preview, fetch the `coder_app` URL and proxy through VK's
   preview-proxy crate to keep the instrumentation bundle.

**Caveats**:

- AGPL-3.0 of Coder doesn't infect VK (network use is fine), but
  enterprise SSO / templates may need the paid tier.
- Cold-start cost: a Coder workspace boot is seconds-to-minutes vs. VK's
  millisecond worktree creation. For interactive iteration this is a
  regression unless prebuilds are configured.
- Two control planes: Coder owns the runtime, VK owns the task graph.
  Each system has its own auth, RBAC, audit trail.

## 5. Dokploy Fit Analysis

Dokploy is a **self-hosted Vercel/Heroku** built on Docker Swarm. It
shines at long-lived service deployment with per-PR preview environments
triggered by git provider webhooks. It does *not* fit VK's per-task
ephemeral runtime needs:

- It assumes a deployable artifact (Dockerfile, Compose, Nixpacks); it's
  not designed for stdin/stdout streaming or PTY exposure.
- Its preview-deployment feature is per-PR-against-target-branch, not
  per-task-branch as VK creates dozens of in-flight branches.
- No first-class "ephemeral, kill after 30 min idle" model.

**Where Dokploy IS relevant**:

- **Hosting VK itself** in self-hosted form (the VK Rust server + web
  app) — Dokploy can run that container with TLS, domain, restarts.
- **Publishing finished work**: when a VK task graduates to a real
  preview-share for stakeholders, VK could push a build to Dokploy and
  surface its preview URL alongside the local dev-server iframe. This is
  a different feature than "dev server in iframe".
- A user with both Coder (envs) and Dokploy (deploys) gets a clean split:
  Coder = inner-loop runtime, Dokploy = outer-loop preview hosting.

## 6. Preview Routing Approaches

| Approach | How it works | Fits VK |
|----------|-------------|---------|
| Local `localhost:PORT` iframe (today) | VK runs dev server in worktree, embeds `http://localhost:PORT` in iframe | Only works when browser and VK server are on same machine. Breaks for VIB-28. |
| VK preview-proxy with same-origin path | Reverse-proxy `/preview/{task}/...` through VK | Already partially built. Best path forward; preserves cookies, eliminates X-Frame-Options issues. Works for remote VK. |
| Wildcard subdomain via Caddy/Traefik | `task-{id}.preview.example.com` with wildcard TLS, routed by reverse proxy | Production-grade. Requires DNS + TLS infra. Good for shared/team VK. |
| Cloudflare Tunnel / ngrok / Pinggy | Outbound tunnel from each session | Trivial to start, cost/quota concerns at scale, breaks offline |
| Coder's `coder_app` wildcard host | Built into Coder, wildcard-routed to workspace agent | Free if delegating to Coder |
| Daytona preview proxy | Per-sandbox preview URL via Daytona's `/apps/proxy` | Free if delegating to Daytona |

**For VK's same-host issue (VIB-28)**: extend the existing
`preview-proxy` crate to route by task-id path prefix (or, for prod-style
deploys, wildcard subdomain), and rewrite absolute asset URLs in HTML +
HMR WebSocket URLs. Coder solves this for free if delegated. Tunnels are
a fallback for users without DNS control.

## 7. Worktree Management as Code

Verdict: **keep VK's worktree manager**.

- VK already wraps `git2-rs` + git CLI, with proper cross-process locking
  for race-free creation. Replacing this with `worktrunk` or
  `git-worktree-cli` would be a downgrade — both are CLI tools, not
  embeddable libraries with VK's locking semantics.
- The only library-level alternative is staying on `git2-rs` (which VK
  already does). `gix` (gitoxide) is the modern pure-Rust alternative
  but its worktree support is still maturing.
- Outsourcing worktree creation to Coder means losing the millisecond
  inner-loop. Keep worktrees as the *default*, optional Coder/Daytona
  delegation as a *provider*.

## 8. Process Isolation — Right Tradeoff

| Level | Boot | Security | Ergonomics | Right for VK? |
|-------|------|----------|------------|---------------|
| Worktree-only (today) | <100ms | None — same UID, same kernel, same FS root | Best inner-loop | Default for trusted local use |
| Container per session | ~1s | OS namespaces, can collide on host kernel CVEs | Good; needs Docker/Podman | Right for shared VK (team) and untrusted prompts |
| microVM (Firecracker) | ~125–200ms (warm snapshot ~28ms) | Hardware boundary | Heavy ops; Linux/KVM only | Overkill for self-host VK; appropriate if you ever offer "VK Cloud" |

**Recommendation**: keep worktree as default; add a *container-per-task*
mode (devcontainer.json or auto-generated Dockerfile from VK's setup
script). Don't build a microVM stack — delegate to Daytona/E2B/Coder if
that level is needed.

## 9. Terminal Access

xterm.js + node-pty over WebSocket is the unanimous pattern (Coder,
Gitpod, VS Code Web, every "shell in browser" tutorial since 2018). VK
likely already does this. Keep it. The only architectural choice is *where*
the PTY runs:

- Local: PTY on VK server, attached to worktree dir (today).
- Coder: forward to Coder's agent PTY via the agent SSH or a reconstructed
  WebSocket bridge.
- Daytona: each sandbox has a built-in shell endpoint; just adapter code.

## 10. Top 3 Recommendations

### #1 — Define `RuntimeProvider` trait, default to local worktree

Refactor `local-deployment` so that runtime creation, exec, port-expose,
and teardown go through a small trait. Implement `LocalWorktree` (today)
and one of `CoderWorkspace` *or* `DevcontainerLocal` next. This is the
single highest-leverage change: every other decision becomes pluggable.
Effort: 1–2 weeks for trait + LocalWorktree refactor, 1–2 weeks per
additional provider.

### #2 — Add devcontainer.json support as the contract for runtime config

VK's setup/cleanup/dev scripts are a non-portable subset of devcontainer
lifecycle (`postCreateCommand`, `postStartCommand`, `forwardPorts`, etc.).
Adopt devcontainer.json as the canonical project config; auto-migrate
existing VK script fields. Pays off across DevPod, Coder, GitHub
Codespaces, Daytona, Beam — anything that reads the spec. Effort: 1
week schema + migration + UI.

### #3 — Harden preview-proxy for remote VK + add wildcard subdomain mode

Solve VIB-28 in VK itself, not by delegation. Extend `preview-proxy` to:
- Route by `/p/{task-id}/...` with full URL/HMR rewriting.
- Optionally bind a wildcard `*.preview.<host>` for shared deployments.
- Keep the bippy/devtools instrumentation working in both modes.
This unlocks team/shared-VK deployments without forcing Coder. Effort:
1–2 weeks.

## 11. Strategic Verdict

**SPLIT-RESPONSIBILITIES**, not full delegation.

- KEEP in VK: kanban + task graph, executor adapters, git/diff layer,
  preview-proxy with instrumentation bundle, terminal frontend, review UI.
- DELEGATE optionally: actual environment provisioning, when the user
  wants stronger isolation or remote/team usage. Provider pattern lets
  Coder be one option among several rather than a hard dependency.
- ADOPT as standard: devcontainer.json for project-level runtime config.

This preserves VK's USPs (parallel agents, review-first kanban, fast
inner loop) while letting power users with Coder / Daytona / Dokploy /
Emdash plug those in instead of VK's local-only runtime.

## 12. Migration Effort Estimate

| Step | Effort | Risk |
|------|--------|------|
| `RuntimeProvider` trait + extract `LocalWorktree` | 1–2 wk | Low — pure refactor |
| devcontainer.json schema + migration of existing scripts | 1 wk | Low |
| preview-proxy: path-prefix routing + URL rewrite + HMR | 1–2 wk | Medium — HMR rewrites are fiddly |
| `CoderRuntimeProvider` (REST API + agent SSH bridge) | 2–3 wk | Medium — auth, cold start, log streaming |
| `DevcontainerLocalProvider` (Docker + @devcontainers/cli) | 2 wk | Low — well-trodden path |
| `DaytonaProvider` (SDK call) | 1 wk | Low — clean SDK |
| Wildcard subdomain support (Caddy/Traefik integration) | 1 wk | Low |
| Total to ship #1+#2+#3 + Coder provider | 6–9 wk for one engineer | Medium overall |

## 13. Risks

1. **Two control planes**: Coder owns workspace state, VK owns task
   state; drift, orphaned workspaces, billing surprises. Mitigate with a
   reconciler loop and explicit "owned by VK" tags.
2. **Cold-start regression**: Coder/Daytona environments boot in seconds,
   not milliseconds. Users on local worktrees today will feel it.
   Mitigate with prebuilds + keeping local as default.
3. **Devcontainer.json adoption friction**: existing VK projects have
   ad-hoc setup scripts. Auto-migration must be generous and reversible.
4. **AGPL of Coder/Daytona**: fine for VK as a network consumer, but
   anyone *forking VK to embed* Coder code needs care. VK's MIT/Apache
   posture is preserved as long as we only call APIs.
5. **Preview-proxy URL rewriting breaks on exotic frameworks**: HMR over
   WebSocket, source maps, dynamic imports; Vite/Next.js/SvelteKit each
   have quirks. Need a test matrix.
6. **VIB-15 / Emdash overlap**: SSH-bridge runtime is yet another
   provider; coordinate so it doesn't get reinvented inside the Coder
   provider. Treat Emdash bridge as `RuntimeProvider::SshRemote`.
7. **Dokploy false-positive**: don't let users assume Dokploy replaces
   the runtime. Document it clearly as outer-loop deploy hosting.

## Sources

- [coder/coder GitHub](https://github.com/coder/coder)
- [Coder Tasks docs](https://coder.com/docs/ai-coder/tasks)
- [Coder Dev Containers Integration](https://coder.com/docs/admin/integrations/devcontainers/integration)
- [Coder Workspace Lifecycle](https://coder.com/docs/user-guides/workspace-lifecycle)
- [Coder Workspaces API](https://coder.com/docs/reference/api/workspaces)
- [daytonaio/daytona GitHub](https://github.com/daytonaio/daytona)
- [Daytona Sandboxes](https://www.daytona.io/docs/en/sandboxes/)
- [loft-sh/devpod GitHub](https://github.com/loft-sh/devpod)
- [Dokploy GitHub](https://github.com/Dokploy/dokploy)
- [Dokploy Preview Deployments](https://docs.dokploy.com/docs/core/applications/preview-deployments)
- [Gitpod Flex deprecation overview (Harness)](https://www.harness.io/blog/gitpod-saas-is-being-deprecated-what-are-your-options)
- [Hocus discontinuation](https://github.com/hocus-dev/hocus)
- [devcontainers spec](https://containers.dev/implementors/spec/)
- [devcontainer.json reference](https://containers.dev/implementors/json_reference/)
- [Dev Container Lifecycle](https://deepwiki.com/devcontainers/spec/2.3-dev-container-lifecycle)
- [E2B GitHub](https://github.com/e2b-dev/E2B)
- [Northflank: self-hostable alternatives to E2B](https://northflank.com/blog/self-hostable-alternatives-to-e2b-for-ai-agents)
- [Northflank: how to sandbox AI agents 2026](https://northflank.com/blog/how-to-sandbox-ai-agents)
- [Firecracker microvm](https://firecracker-microvm.github.io/)
- [git2-rs](https://github.com/rust-lang/git2-rs)
- [git2 Worktree docs](https://docs.rs/git2/latest/git2/struct.Worktree.html)
- [Worktrunk (parallel-agent worktrees)](https://github.com/max-sixty/worktrunk)
- [Augment: git worktrees for parallel AI agents](https://www.augmentcode.com/guides/git-worktrees-parallel-ai-agent-execution)
- [Penligent: git worktrees need runtime isolation](https://www.penligent.ai/hackinglabs/git-worktrees-need-runtime-isolation-for-parallel-ai-agent-development/)
- [xterm.js](https://xtermjs.org/)
- [VK issue #963 – cannot preview / start dev server](https://github.com/BloopAI/vibe-kanban/issues/963)
- [VK issue #344 – remote VK iframe](https://github.com/BloopAI/vibe-kanban/issues/344)
- [VK issue #2330 – custom preview URL pattern](https://github.com/BloopAI/vibe-kanban/issues/2330)
- [Caddyfile patterns](https://caddyserver.com/docs/caddyfile/patterns)
- [Traefik wildcard hosts](https://hazaveh.net/2025/02/wildcard-subdomain-router-in-traefik/)
- [Awesome tunneling list](https://github.com/anderspitman/awesome-tunneling)
