# Discord Chat Exporter — Operator Recipe

Headless export of Discord channels + attachments for downstream agent
ingestion, using [Tyrrrz/DiscordChatExporter][dce] (DCE).

Tracking issue: **VIB-188** (companion to VIB-187 — VK community deep-dive).

---

## ⚠️ ToS and risk — read first

DCE is dual-use. Two ways to authenticate:

| Mode | Token source | Discord ToS | Recommendation |
|---|---|---|---|
| **Bot token** | Discord Developer Portal → application → Bot | ✅ Allowed for the bot's installed servers | **Prefer this** when you control / are admin of the target server |
| **User token** | Browser DevTools on a logged-in account | ❌ **Against Discord ToS** — "self-bot" / automated user account; can result in account ban | Last resort only, for read-only personal-data export, at the user's own risk |

The wrapper does not care which token type you supply — Discord enforces the
difference server-side. **It is your responsibility** to confirm:

1. You have the right to export the target channel's content (your own DMs and
   server-admin channels are clearly fine; community servers where you're a
   regular member are murkier).
2. If you use a user token, you accept the ToS risk to your account.
3. Exported content (especially attachments — images can be sensitive) is
   stored locally; treat the output directory as private data.

Bot-token path needs the **Message Content Intent** enabled in the Developer
Portal and the bot to be a member of the target server. A server admin
installing a bot they own to export their own server is the cleanest path.

---

## Install — environment requirements

The wrapper script `.holicode/scripts/discord-chat-export.sh` supports two
runtime modes, chosen via `--mode`:

### `--mode docker` (preferred for portability)

- Image: `tyrrrz/discordchatexporter:stable` (Docker Hub, multi-arch).
- Pulled lazily on first run.
- No `.NET` runtime needed on the host.
- **Known constraint in this Coder workspace**: docker-in-docker here uses
  `crun` as default runtime, which fails to exec the DCE image with
  `OCI runtime create failed: ... exec format error`. Switching to `runc`
  then fails on procfs (`unsafe procfs detected: openat2 ... ip_unprivileged_port_start`).
  On a normal Linux host this Just Works; here, use `--mode cli` instead.

### `--mode cli` (default fallback, works in this workspace)

- Downloads the self-contained release zip from GitHub releases on first run
  (no `.NET` runtime install needed — DCE ships everything in the zip).
- Cached at `~/.cache/discordchatexporter/<version>/`.
- Supports linux-x64, linux-arm64, linux-arm.
- Pinned version: `2.47.1` (override via `DCE_VERSION` env or by editing the script).

### `--mode auto` (default)

Tries docker if the daemon is reachable; falls back to `cli` otherwise. On
this workspace it'll silently fall through to `cli` due to the docker
constraint above.

### Optional extras

- `jq` — produces nicer `index.md` stats. Install with `apt-get install -y jq`.
- `util-linux script` — used by the wrapper to fake a PTY around DCE (without
  it, Spectre.Console silently suppresses error output). Pre-installed on
  Coder workspaces. If missing, errors will be invisible; install via
  `apt-get install -y bsdmainutils`.

---

## Acquire credentials

### Bot token (recommended)

1. https://discord.com/developers/applications → **New Application** (or pick existing).
2. Bot → **Reset Token** → copy the token (shown once).
3. Bot → enable **Message Content Intent** (required to export message bodies).
4. OAuth2 → URL Generator → scopes `bot`, permissions: `Read Messages/View Channels`, `Read Message History` (`66560` decimal).
5. Open the generated URL, install the bot in the target server.
6. Save the token to a file **outside the repo**:
   ```bash
   umask 077
   echo 'MTAxxxxxxxxx.Yzzzz.AAAAAA' > ~/secrets/discord-bot.token
   ```

### User token (NOT recommended — ToS violation)

Only if you must export private DMs of your own account. Three options:

1. **DevTools Network tab** (most reliable, least clever):
   - Discord web → `Ctrl+Shift+I` → Network tab → `F5`.
   - Filter for `messages` or `science`.
   - Click an entry → Headers → copy `authorization:` value.

2. **DevTools Application/Local Storage**:
   - DevTools → Application → Local Storage → `https://discord.com`.
   - Filter rows for `token` (Discord moves this around; not always present).

3. **DevTools Console snippet** (Tyrrrz's helper):
   ```js
   let m;webpackChunkdiscord_app.push([[Math.random()],{},e=>{for(let i in e.c){let x=e.c[i];if(x?.exports?.getToken){m=x;break}}}]);m&&console.log("Token:",m.exports.getToken());
   ```

In all cases:
```bash
umask 077
echo 'NzczMz...' > ~/secrets/discord-user.token
```

### Channel and guild IDs

1. Discord client → Settings → **Advanced** → enable **Developer Mode**.
2. Right-click a channel / server → **Copy Channel ID** / **Copy Server ID**.

---

## Wrapper invocation

Full flag list: `./.holicode/scripts/discord-chat-export.sh --help`

### Most common: export last N days of a channel as JSON + attachments

```bash
./.holicode/scripts/discord-chat-export.sh \
    --token-file ~/secrets/discord-bot.token \
    --channel    123456789012345678 \
    --out        ./out/discord/vk-general \
    --since      2026-04-18
```

Output layout:

```
out/discord/vk-general/
├── <channel-name> - <export-range>.json    # DCE auto-names the file
├── attachments/                            # downloaded media (--media)
│   └── ...                                 # filenames suffixed with content hash
└── index.md                                # human-browsable summary (wrote by wrapper)
```

`index.md` contains:

- generation metadata (params used, timestamp)
- file listing (links to the JSON + attachment count)
- if `jq` is available: channel/guild name, message count, first/last timestamps

### List channels in a guild (e.g. to find a channel ID)

```bash
./.holicode/scripts/discord-chat-export.sh \
    --token-file ~/secrets/discord-bot.token \
    --list-channels 987654321098765432
```

### Other useful flag combos

| Goal | Flags |
|---|---|
| Skip attachments (text only, fast) | `--no-media` |
| HTML for human review (dark theme) | `--format HtmlDark` |
| Include forum/active threads | `--threads Active` |
| Split huge channels by message count | `--partition 1000` |
| Constrain to date window | `--since 2026-01-01 --before 2026-04-01` |
| Force Docker mode (when daemon is healthy) | `--mode docker` |
| Force CLI mode (skip docker probe) | `--mode cli` |

---

## Smoke test (what was run during the VIB-188 spike)

Without real credentials, the spike validated:

1. **`--help` output renders** — flag list + ToS warning visible.
2. **Flag validation** — missing `--token-file`, missing file, missing
   `--channel` / `--out` all produce clear errors.
3. **Repo-safety guard** — supplying a `--token-file` path **inside** the repo
   is refused (prevents accidental `git add`).
4. **DCE binary download** — self-contained `linux-arm64` zip downloads,
   unzips, and caches at `~/.cache/discordchatexporter/<version>/`.
5. **DCE auth error surfaces via PTY shim** — running with a dummy token
   produces a readable
   `DiscordChatExporter.Core.Exceptions.DiscordChatExporterException: Authentication token is invalid.`
   on stderr, exit code `1`. (Without the PTY shim, Spectre.Console swallows
   the error; the wrapper handles this transparently.)
6. **Docker mode is documented but blocked** on this Coder workspace by
   docker-in-docker runtime constraints (`crun` exec format error, `runc`
   procfs guard). The Docker path is left in for portability outside this env.

A full end-to-end export (real token → real channel → JSON + media on disk)
is **deferred until the user supplies credentials**. The wrapper is ready to
fire as-is.

---

## Troubleshooting

| Symptom | Likely cause | Fix |
|---|---|---|
| `Authentication token is invalid.` | Token wrong, expired, or scoped wrong (user vs bot) | Re-acquire per § "Acquire credentials"; bot tokens also need Message Content Intent enabled |
| `Forbidden (403)` on channel | Bot not invited to server, or channel-level role permissions block it | Re-invite bot with `View Channel` + `Read Message History`; for user-token, you must be a member of the server |
| `429 Too Many Requests` / very slow | Hit Discord rate limit | Wrapper sets `--respect-rate-limits true` by default; just wait. For very large exports, add `--partition 1000` to checkpoint progress |
| `404 Not Found` channel | Bad channel ID (off by one digit) or channel deleted | Use `--list-channels GUILD_ID` to enumerate |
| No output, exit 1, no error message | Running on a host without util-linux `script` AND no TTY → Spectre.Console suppresses output | `apt-get install -y bsdmainutils`, or run interactively |
| `exec format error` in docker mode | Coder workspace docker-in-docker runtime quirk | Use `--mode cli` |
| Wrapper aborts: "token file is inside the repo" | Token file path resolves under the repo root | Move to `~/secrets/` or `/tmp/` |
| Attachments missing for some messages | Discord CDN URLs expire; if you re-run later, `--reuse-media` keeps already-downloaded ones | Wrapper already passes `--reuse-media`; just keep the output dir between runs |

---

## Idempotency / re-runs

Re-running the wrapper with the same `--out` and same date window:

- DCE re-fetches messages (cheap if cached on Discord side, otherwise hits API again).
- DCE overwrites the JSON / HTML / CSV file in place.
- Attachments under `attachments/` are **reused** (`--reuse-media` is on by default), so re-runs don't re-download media.
- The wrapper rewrites `index.md` with fresh metadata.

Safe to wipe `--out` and re-run from scratch if you suspect corruption.

---

## Threat model recap (for the agent invoking this)

When an orchestrator agent is handed a token-file path by the user:

1. **Never log the token's contents.** The wrapper reads it from disk into
   `$DISCORD_TOKEN` and passes it to DCE via env var — never argv.
2. **Never commit the token file** or the export output directory unless
   the user explicitly says so. Both are covered by `.gitignore` entries
   added by this spike, but agents should still grep before `git add -A`.
3. **Treat exported content as PII**. Channel messages can contain personal
   info, real names, private IDs, etc. Pre-redact before pasting into a PR
   summary or external system.
4. **Bot vs user** — if the user provides a user token, surface the ToS
   risk back to them before running, even if they already acknowledged it
   upstream. One reminder is cheap; an unintended ban is not.

---

## References

- [DiscordChatExporter repository][dce]
- [DCE CLI documentation](https://github.com/Tyrrrz/DiscordChatExporter/blob/master/.docs/Using-the-CLI.md)
- [DCE token + IDs guide](https://github.com/Tyrrrz/DiscordChatExporter/blob/master/.docs/Token-and-IDs.md)
- Discord Developer Portal: https://discord.com/developers/applications
- Parent epic: VIB-98
- Companion spike: VIB-187 (consumer of this export pipeline)

[dce]: https://github.com/Tyrrrz/DiscordChatExporter
