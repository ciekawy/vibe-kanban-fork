# Area B — Agile Board: Alternatives Research

Status: research-only. April 2026.
Scope: VK's "Agile Board" (issues, projects, organizations, members, workspaces, repo links, MCP).

## 1. Executive summary

- **Upstream is dead for kanban.** PR [#3387](https://github.com/BloopAI/vibe-kanban/pull/3387) replaced `ProjectKanban.tsx` with a `ProjectSunsetPage` whose only CTA is "Export data". Continuing on the BloopAI fork means owning the entire Area B surface (issues + projects + orgs + workspace linkage + MCP) without upstream patches. Inaction is the most expensive option.
- **Plane.so is the only credible drop-in.** AGPL-3.0, 48.6k stars, last commit April 2026, official MCP server with 100+ tools across 20 categories (work items, cycles, modules, epics, milestones, labels, states, comments, links, relations, work logs, pages, workspaces). Sub-issues, parent/child, custom fields, multi-repo via project linking — all native. Postgres-backed; matches VK's remote story.
- **GitHub Issues + Projects v2 is "good enough" but not a full replacement** for the orchestrator use case. The official `github-mcp-server` (MIT, 29.4k stars, v1.0.3 April 2026) covers issues + projects well, but Projects v2 GraphQL has hard gaps: cannot create/edit Status field columns, cannot create custom fields via API, cross-repo boards are supported but sub-issues across repos are still in public preview. Acceptable for a single-org single-team flow; awkward for VK's multi-project / multi-org model.
- **Workspace concept is muddled.** VK currently models a workspace as a single git worktree with N linked repos (`workspace_repos` join table) and an optional `task_id`. The user's instinct — "an issue has an assigned workspace, which works on one or more repositories" — is already what the schema does. The naming is what's broken: VK overloads "workspace" for both (a) Linear-style org tenant *and* (b) a code execution sandbox. Recommend renaming the execution sandbox to **session-environment** or **agent-sandbox** and reserving "workspace" for the tenant-level container (matches Linear, Plane, GitHub).
- **Recommended verdict: REPLACE-WITH-PLANE for issues/projects, KEEP VK's workspace+session+MCP layer as a thin shim** that mirrors Plane issues into local SQLite and adds the agent-execution fields (container_ref, branch, setup_completed_at). Estimated 4–7 person-weeks.

## 2. VK's current implementation summary

**Issue model** (`crates/api-types/src/issue.rs`): `id`, `project_id`, `issue_number`, `simple_id`, `status_id`, `title`, `description`, `priority` (urgent/high/medium/low), `start_date`, `target_date`, `completed_at`, `sort_order` (manual ordering as f64), `parent_issue_id`, `parent_issue_sort_order`, `extension_metadata` (JSON), `creator_user_id`. Search supports filters by status, priority, parent, assignee, tag, free-text.

**Workspace model** (`crates/db/src/models/workspace.rs` + `workspace_repo.rs`):
- `Workspace`: `id`, `task_id` (optional), `container_ref` (filesystem path), `branch`, `setup_completed_at`, `archived`, `pinned`, `name`, `worktree_deleted`. This is an *agent execution sandbox*.
- `WorkspaceRepo` join: `workspace_id` × `repo_id` × `target_branch`. Many-to-many: a single workspace can span multiple repos, each with its own target branch. Already supports the user's intuition.
- Cleanup logic: archived workspaces expire after 1h, others after 72h.

**Remote model** (`crates/remote/src/db/workspaces.rs`): a remote `Workspace` is the *tenant container* — has `project_id`, `owner_user_id`, `issue_id`, `local_workspace_id` (sync ref), counters for files/lines changed.

**The naming overload is real.** Local DB "workspace" = sandbox. Remote DB "workspace" = tenant-with-issue-link. ElectricSQL syncs them. This is the source of VK-51's confusion.

**MCP surface** (`crates/mcp/src/task_server/tools/workspaces.rs`): `list_workspaces`, `start_workspace`, `update_workspace`, `delete_workspace`, `link_workspace_issue`, plus 30+ issue/repo/session tools. This is large — replacing it wholesale would also replace orchestrator behaviour.

## 3. Alternatives matrix

| Tool | License | Lang | Hosting | MCP | Multi-repo | Last commit | URL |
|---|---|---|---|---|---|---|---|
| Plane | AGPL-3.0 | TS+Python | Docker/K8s, SaaS | Official, 100+ tools, stdio+HTTP+OAuth | via project links | Apr 2026 (v1.3.0) | https://github.com/makeplane/plane |
| Huly Platform | EPL-2.0 | TS+Svelte | Docker | None official (community only) | GitHub bi-directional sync | Apr 2026 (v0.7.413) | https://github.com/hcengineering/platform |
| Tegon | AGPL-3.0 | TS | Docker | None | Limited | **Archived Jun 2025** | https://github.com/tegonhq/tegon |
| OpenProject | GPL-3.0 | Ruby | Docker, package | Official (Enterprise add-on, v17.2 Mar 2026) + 3 community | via projects | Active | https://github.com/opf/openproject |
| Forgejo | MIT/GPL | Go | Docker, binary | Community (raohwork, kunde21) | Per-repo | Active | https://codeberg.org/forgejo/forgejo |
| Gitea | MIT | Go | Docker, binary | Community (raohwork) | Per-repo | Active | https://github.com/go-gitea/gitea |
| Kanboard | MIT | PHP | Single container | None | None | Active (low cadence) | https://github.com/kanboard/kanboard |
| Taiga | MPL-2.0 | Python+Angular | Docker | None | Limited | Active | https://github.com/taigaio/taiga-back |
| Focalboard | MIT | Go+TS | Docker | Community | None | **Maintenance-only since Mattermost merged into Boards** | https://github.com/mattermost/focalboard |
| Leantime | AGPL-3.0 | PHP | Docker | None | None | Active | https://github.com/Leantime/leantime |
| GitHub Issues+Projects v2 | proprietary SaaS | — | SaaS only | Official `github-mcp-server` MIT, 30+ toolsets, v1.0.3 Apr 2026 | Cross-repo project boards native; sub-issues cross-repo in public preview | Apr 2026 | https://github.com/github/github-mcp-server |
| Linear | proprietary SaaS | — | SaaS only | Official remote MCP (initiatives, milestones, projects updated Feb 2026) | Per-repo links | n/a | https://linear.app/docs/mcp |

Self-hostable + active + MCP-ready short list: **Plane, OpenProject, Forgejo/Gitea (with community MCP)**. Tegon is archived. Focalboard is dormant. Huly is broad but lacks MCP.

## 4. GitHub Issues + Projects v2 deep dive

### What works
- **Sub-issues**: GA-ish (public preview) in `2024-12-12` changelog, REST + GraphQL with `GraphQL-Features: sub_issues` header. Parent ID, child list, automatic progress fields. Cross-repo display works.
- **Cross-repo boards**: Projects v2 supports issues from any repo in the org, displayed in one board.
- **Custom fields**: Single-select, number, text, date, iteration. Read/write via GraphQL once IDs are known.
- **MCP**: `github/github-mcp-server` v1.0.3 (April 2026), MIT, ~30 toolsets. Includes `issues`, `projects` (consolidated `projects_list`/`projects_get` cut context use 50%), `pull_requests`, `repositories`. OAuth scope filtering hides unauthorised tools. Insiders mode for previews.

### What doesn't
- **Cannot create or edit Status field** (the Kanban columns) via API. Status options are board-scoped and admin-only via UI. ([community discussion #44265](https://github.com/orgs/community/discussions/44265))
- **Cannot create new custom fields** via GraphQL — only update values. Schema is admin-managed.
- **No native concept of priority** as an enum — must be modelled as a custom single-select field per project.
- **Sort order**: Projects v2 has manual ordering but the `position` field is opaque and rate-limited to mutate.
- **Tags** = labels, repo-scoped, not org-scoped. Tag taxonomy fragments across repos.
- **Multi-repo issues**: an issue lives in exactly one repo. No issue-spanning-repos. VK's `workspace_repos` model maps onto "one issue, project links to repos via project field" — workable but lossy.
- **Webhooks for projects v2** are still preview-quality; no fine-grained item-event stream comparable to ElectricSQL.
- **Self-hosting**: GitHub Enterprise Server has Projects v2 but at a steep price.

### Verdict on GitHub-as-backend
"One simple alternative" — yes, for a small open-source-y team that already lives in GitHub. **Not a full replacement** for VK's data model because:
1. VK has org-level issues that span repos. GitHub forces a primary repo per issue.
2. VK's `extension_metadata` JSON for orchestrator state has no equivalent — would need to live in custom fields or a sidecar DB.
3. VK's `simple_id` and per-project numbering already mirror GitHub issue numbers, so migration is cheap if you accept the constraints.
4. Status column management requires manual setup per project — cannot bootstrap programmatically.

## 5. The "workspace" abstraction — recommended model

The user's framing is correct and matches the existing schema:

> An issue has an assigned workspace, which works on one or more repositories.

The schema already supports this via `workspaces` ⟶ `workspace_repos` ⟶ `repos`. What needs to change is **vocabulary**, not structure.

Industry conventions in 2026:
- **Linear** and **Plane**: "Workspace" = the tenant (org-equivalent). Issues live inside a workspace. Linear "Cycles" = sprints.
- **GitHub Codespaces**: a "codespace" is a single dev container; multi-repo support is via `customizations.codespaces.repositories` in `devcontainer.json`. Confirms one-codespace-many-repos is the right shape.
- **Coder**: a "workspace" is a Terraform-provisioned dev environment, agnostic to git provider. Multi-repo natural.
- **Gitpod**: "workspace" = dev container; supports `.gitpod.yml` multi-repo via prebuilds.

**Recommended terminology for VK**:

| Current VK term | Confusion | Recommended rename |
|---|---|---|
| Workspace (local DB) | Overloaded — means the agent sandbox | **Session-environment** or **agent-sandbox** |
| Workspace (remote DB) | Overloaded — means the tenant scope | **Tenant** or keep as "Workspace" Linear-style |
| Project | OK — kanban container of issues | unchanged |
| Repo | OK | unchanged |

If using Plane as backend, adopt Plane's vocabulary: **Workspace** = tenant, **Project** = kanban, **Cycle** = sprint, **Module** = epic. Keep VK's local "agent-sandbox" as a separate concept — it is genuinely a different abstraction (executable filesystem with git worktrees) and shouldn't be conflated.

Coder/Dokploy relevance: **none for issue tracking**, but they're orthogonally useful as the *runtime* for the agent-sandbox — replace VK's local container_ref with a Coder workspace ID, and remote/multi-tenant deployments become much cleaner.

## 6. Top 3 recommendations

### Recommendation 1: Plane + thin VK shim (PRIMARY)

**Why**: Plane is the closest data-model match to VK's existing `Issue` schema. AGPL is permissive enough for an internal tool. The MCP server (100+ tools) covers everything VK's MCP exposes today for issues. Plane's `Module` ≈ VK's epic, `Cycle` ≈ sprint, `Workspace` ≈ org. Postgres-native = matches VK's remote ElectricSQL story.

**How**:
1. Run Plane self-hosted in Docker.
2. Replace `crates/db/src/models/issue.rs` calls with a Plane API client crate.
3. Keep `workspaces` + `workspace_repos` + `sessions` + execution tables locally — these are the agent-runtime concern Plane has no business with.
4. Store Plane issue ID in `workspace.task_id` (already exists as Uuid; Plane uses Uuids).
5. Federate VK MCP to Plane MCP via tool delegation (VK MCP for sandbox/session; Plane MCP for issues). Or wrap both behind a single MCP gateway.

**Migration**: Issue → Plane work item with custom field for `extension_metadata`. Tags → Plane labels. Priority → Plane priority enum (1:1). Statuses → Plane states. Sub-issues → Plane parent_id (1:1).

**Risk**: AGPL-3.0 may concern enterprise users distributing the bundle. Plane Cloud add-ons are paid.

### Recommendation 2: GitHub Issues + Projects v2 (LOW-LIFT)

**Why**: Already used by user. Official MCP. Zero hosting cost.

**How**: 
1. One GitHub repo per VK project (or one repo, multiple Projects v2 boards).
2. Use Projects v2 for the kanban view; map VK columns → Status field options (set up manually once per project).
3. `extension_metadata` → custom single-select / text fields.
4. Workspace + session + repo links stay in VK local SQLite.
5. Use `github-mcp-server` for orchestrator; expose VK MCP only for sandbox ops.

**Migration**: Issue.title → issue title. Description → markdown body. Priority → custom field. Tags → labels. Sub-issues → GitHub sub-issues. Sort order → Projects v2 manual position.

**Risk**: Custom field schema not creatable via API (manual setup per project). No org-spanning issues. Lock-in to GitHub. Status column changes manual.

### Recommendation 3: Simplify-and-own (Forgejo + sidecar)

**Why**: If permissive license + full-control + self-host trumps polish.

**How**: Use Forgejo for issues + repos (already self-hostable, federated). Forgejo has issue kanban boards. Use community Forgejo MCP (raohwork). Keep VK as the orchestrator + sandbox layer; trim the issue/project tables.

**Risk**: Forgejo's project boards are basic vs Plane/Linear. No first-party MCP. No cross-repo issues without custom work. ActivityPub federation interesting but unproven for kanban.

## 7. Strategic verdict

**REPLACE-WITH-PLANE for issues/projects/orgs/members; KEEP-AND-OWN VK's workspace+session+MCP layer as a sandbox runtime**.

Reasoning:
- Issue tracking is a solved, commodity problem. BloopAI sunsetting confirms the upstream maintainers reached the same conclusion. Reinventing this on a fork is sustaining-engineering tax with negative ROI.
- The agent-sandbox concept (git worktrees, container_ref, setup scripts, multi-repo execution, session lifecycle) is **VK's actual differentiator** and has no good off-the-shelf alternative.
- Plane gives 90% of VK's issue features for free, with an actively-maintained MCP that's likely more complete than VK's own.
- Renaming local "Workspace" → "Sandbox" or "AgentEnvironment" eliminates the cognitive overload at zero functional cost.

**Fallback**: If AGPL is unacceptable, the GitHub Issues + Projects v2 path is a viable B-tier replacement with the noted gaps.

**Do not**: maintain a fork of upstream VK kanban code unless 6+ months of dedicated maintenance capacity is committed. The surface area (issues, statuses, priorities, tags, sub-issues, custom fields, sort, search, filters, members, orgs, ElectricSQL sync, MCP) is too large.

## 8. Migration effort estimate

| Path | Person-weeks | Notes |
|---|---|---|
| Keep upstream fork as-is | 8–16+/year ongoing | Sustaining cost; growing as upstream diverges |
| Replace with Plane + shim | **4–7 weeks one-time** | API client, schema mapping, MCP federation, UI link-out or embed |
| Replace with GitHub Issues+Projects | 3–5 weeks one-time | Custom field setup, GraphQL client, MCP wiring |
| Forgejo + sidecar | 5–8 weeks one-time | Plus unknowns around community MCP completeness |
| Simplify-and-own (gut existing UI to bare-bones list) | 2–3 weeks | Drops most kanban features but stops sustaining bleed |

Expected breakdown for the Plane path:
- 1w: Plane self-host + Postgres + auth wiring
- 1w: Rust API client crate (Plane has OpenAPI; can codegen)
- 1–2w: Replace VK issue/project/org/member endpoints with Plane proxies; preserve `extension_metadata`
- 1w: MCP federation — keep VK MCP for sandbox tools, add Plane MCP for issue tools
- 1–2w: Frontend — replace kanban routes with iframe/redirect to Plane, or rebuild minimal table view
- 0.5w: Data migration script (one-shot SQL → Plane API)

## 9. Risks

- **AGPL exposure** (Plane): if VK is distributed with Plane bundled, copyleft applies. Mitigation: keep Plane as a separately deployed service consumed via API.
- **Plane API stability**: 1.3.0 is recent; breaking changes possible. Mitigation: pin via OpenAPI spec, integration tests.
- **MCP fragmentation**: running both VK MCP and Plane MCP as separate tools may confuse orchestrator agents. Mitigation: build a thin MCP gateway that namespaces tools, or use VK's existing MCP as the single facade and proxy Plane.
- **GitHub lock-in** (rec 2): future migration off GitHub becomes hard once custom fields and Projects v2 boards are populated.
- **Sub-issues cross-repo** (rec 2): still public preview as of 2026, not GA. Edge cases.
- **Workspace rename churn**: every PR / docs reference / API consumer touches the term. Mitigation: stage as a deprecation alias for 1–2 minor versions.
- **ElectricSQL sync model assumes local-first issue store**: replacing with remote Plane breaks the offline story. Mitigation: cache Plane issues in local SQLite read-only, accept eventual consistency.
- **Tegon-style abandonment**: any chosen alternative could go the way of Tegon (archived June 2025). Plane has the strongest signals against this (48k stars, recent commits, paid cloud business). Huly's per-workspace pricing is also a sustainability tell.
- **Loss of VK-specific UX**: the existing kanban UI has agent-aware affordances (workspace badges, session running indicators on cards). Plane has none of this. Mitigation: keep VK's kanban shell, swap the data layer only — rebuild less, rewire more.

## Sources

- [Plane GitHub](https://github.com/makeplane/plane), [Plane MCP Server](https://github.com/makeplane/plane-mcp-server), [Plane developers MCP docs](https://developers.plane.so/dev-tools/mcp-server)
- [Huly Platform](https://github.com/hcengineering/platform)
- [Tegon (archived)](https://github.com/tegonhq/tegon)
- [OpenProject](https://github.com/opf/openproject), [OpenProject MCP Server docs](https://www.openproject.org/docs/system-admin-guide/integrations/mcp-server/), [OpenProject 17.2 release notes](https://www.openproject.org/docs/release-notes/17-2-0/)
- [Forgejo](https://forgejo.org/), [forgejo-mcp by raohwork](https://github.com/raohwork/forgejo-mcp), [forgejo-mcp by Kunde21](https://github.com/Kunde21/forgejo-mcp)
- [GitHub MCP Server](https://github.com/github/github-mcp-server), [GitHub MCP Projects update Jan 2026](https://github.blog/changelog/2026-01-28-github-mcp-server-new-projects-tools-oauth-scope-filtering-and-new-features/), [GitHub MCP Projects support Oct 2025](https://github.blog/changelog/2025-10-14-github-mcp-server-now-supports-github-projects-and-more/)
- [GitHub Sub-issues public preview](https://github.com/orgs/community/discussions/148714), [Sub-issues docs](https://docs.github.com/en/issues/planning-and-tracking-with-projects/understanding-fields/about-parent-issue-and-sub-issue-progress-fields), [Projects v2 status field limitations](https://github.com/orgs/community/discussions/44265)
- [Linear MCP](https://linear.app/docs/mcp), [Linear Agent MCP support Apr 2026](https://linear.app/changelog/2026-04-23-linear-agent-mcp-support)
- [Vibe Kanban PR #3387 sunset](https://github.com/BloopAI/vibe-kanban/pull/3387)
- [Codespaces multi-repo](https://github.blog/news-insights/product-news/codespaces-multi-repository-monorepo-scenarios/)
- [TechRepublic 2026 OSS Kanban roundup](https://www.techrepublic.com/article/open-source-kanban-boards/)
- [Plane 2026 OSS PM roundup](https://plane.so/blog/top-6-open-source-project-management-software-in-2026)
