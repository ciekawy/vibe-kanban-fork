# B3 — Cross-Platform Packaging

**Scope:** packaging strategy for agent-shell (Bun + Hono backend, React +
Vite + `@assistant-ui/react` frontend, AG-UI events over SSE) across desktop
browser, installable PWA, mobile native (iOS/Android), and desktop native.

**Builds on:** VIB-52 area-f (application shell — recommended dropping Tauri
for VK proper in favor of installable PWA + npx CLI) and area-c (runtime
environment). **Extends with the Capacitor + Ionic React mobile angle that
area-f did not cover, and a sharper minimalism lens for agent-shell-the-PoC
vs VK-the-product.**

---

## 1. Problem statement — what does agent-shell actually need to reach?

agent-shell v0.1 is localhost-only single-session. The packaging question
matters for **v0.2+** when the product premise sharpens. Distinguish honestly
between must-have and nice-to-have, because agent-shell's first principle is
**lightness**.

**Must-have targets (v0.1–v0.2):**

- **Local dev workstation, browser tab on `http://localhost:PORT`.** This is
  the entire MVP. A senior dev with Bun installed runs `bunx agent-shell` (or
  `npx agent-shell` if Node-shimmed) and gets a chat UI in the default
  browser. No installer, no signing, no app store. **This is the right v0.1.**

**Probably-have targets (v0.2):**

- **Installable PWA** at the same URL. One extra line in `index.html`
  (manifest), a tiny service worker, and the user can "Install app" from
  Chrome / Edge / Safari. ~50 LOC. Benefit: a dock icon and a chrome-less
  window. No new build pipeline.

**Genuinely uncertain — needs evidence before committing:**

- **Mobile remote client.** agent-shell on a phone, talking to a CLI agent
  running on a remote dev box (Coder workspace, home server). This is
  exactly AionUI's and CloudCLI's model. The mobile client cannot spawn a
  CLI — phones don't run `claude` binaries — so mobile is **inherently a
  remote-only thin client**. That changes the architecture: backend is not
  co-resident with the UI.
- **Desktop native (Tauri).** Earned its keep when (a) you need
  tray/auto-launch, (b) you want a single-click installer for non-developers,
  (c) you need filesystem access beyond what browser pickers give. For
  agent-shell's developer audience, **all three are weak motivators** — devs
  already have `bunx`/`npx` muscle memory.

**Won't have (be honest):**

- Native iOS/Android packaging by agent-shell itself in v0.2. The PWA-on-iOS
  path covers 80% of mobile use; building TestFlight/Play Store pipelines is
  months of overhead for an experimental PoC. Defer to v0.3+ or never.

---

## 2. Options

| Option | Targets covered | Build pipeline | LOC overhead | Earns keep when |
|---|---|---|---|---|
| **A. Browser tab only** | Desktop browser | None — `bun run dev` | 0 | v0.1 PoC, KISS bar |
| **B. PWA-only** (A + manifest + SW) | Desktop browser, installed PWA, "good enough" mobile via remote client | Vite + `vite-plugin-pwa` | ~150 | v0.2 — 95% of UX wins of native at 1% of cost |
| **C. PWA + thin Tauri desktop shim** | B + native desktop window/tray | Tauri CLI, three OS targets, code signing | ~3–5k (per area-f) | When users demand tray/auto-launch loud enough |
| **D. Capacitor + Ionic React** | Web + iOS native + Android native + (Electron via community plugin) | Capacitor CLI, Xcode, Android Studio, App Store/Play Store accounts | ~2–3k + native toolchain ops | Shipping to consumer mobile; first-class touch UI |
| **E. Tauri 2 mobile** (single framework, all 6 targets) | All targets in one tree | Tauri 2 CLI, Xcode, Android Studio | ~3–5k + Rust learning curve | Desktop-first product expanding to mobile, with Rust team |
| **F. Hybrid — PWA primary + Capacitor wrapper later** | B today, D later when justified | Start with B, add D on demand | B + (D when needed) | Best long-term posture for an experimental product whose mobile demand is unproven |

**Key insight not in area-f:** Capacitor (D) and Tauri 2 mobile (E) are
*parallel* approaches to the same problem (single React codebase → 6
platforms). They differ on the native shell language (web/JS via WebView vs
Rust + WebView). For agent-shell, **the front-end is already React + Vite +
Tailwind** — meaning the *web* artifact is the input either way. The choice
between D and E is mostly: what language do you want the native shell
written in, and how mature is mobile support?

- **Capacitor mobile is mature.** The Ionic team has shipped iOS/Android for
  ~6 years; Capacitor 7 is current as of 2026. Performance: ~2.6 s startup,
  ~48 FPS animation in benchmarks.
- **Tauri 2 mobile is stable but not first-class.** The Tauri team
  explicitly says 2.0 "is not the mobile-first release." Plugin parity with
  desktop is incomplete; iOS physical-device dev requires Xcode tunneling.

For a *minimalist React+Bun PoC*, Capacitor's "wrap your existing web app"
model is the lower-friction match if mobile native ever becomes a real
requirement. Tauri 2's appeal is mostly desktop, and most of *that* appeal
is also covered by PWA installability now.

---

## 3. Packaging coverage matrix

```mermaid
graph TB
    subgraph Targets["Target Platforms"]
        T1[Desktop Browser]
        T2[Installed PWA]
        T3[iOS Native]
        T4[Android Native]
        T5[Desktop Native]
    end

    subgraph Features["Native Capabilities Needed"]
        F1[Local CLI Spawn]
        F2[Filesystem Access cwd picker]
        F3[Push Notifications]
        F4[Tray / Auto-launch]
        F5[App-store Distribution]
    end

    subgraph Options["Packaging Options"]
        O_A[A: Browser tab only]
        O_B[B: PWA only]
        O_C[C: PWA + Tauri shim]
        O_D[D: Capacitor + Ionic React]
        O_E[E: Tauri 2 unified]
    end

    O_A -->|covers| T1
    O_A -.->|local backend spawns CLI| F1

    O_B -->|covers| T1
    O_B -->|covers| T2
    O_B -->|via remote backend| T3
    O_B -->|via remote backend| T4
    O_B -.->|Web Push iOS 16.4+ Chrome Safari Edge| F3
    O_B -.->|Chromium only NO iOS Safari| F2
    O_B -.->|local backend if co-resident| F1

    O_C -->|adds| T5
    O_C -.->|gains tray macOS Linux Win| F4
    O_C -->|inherits| T1
    O_C -->|inherits| T2

    O_D -->|covers| T1
    O_D -->|covers| T2
    O_D -->|first-class| T3
    O_D -->|first-class| T4
    O_D -->|via Electron community plugin| T5
    O_D -.->|native plugins all platforms| F2
    O_D -.->|App Store / Play Store| F5
    O_D -.->|cannot spawn CLI on iOS Android| F1

    O_E -->|covers| T1
    O_E -->|covers| T2
    O_E -->|stable but limited| T3
    O_E -->|stable but limited| T4
    O_E -->|first-class| T5
    O_E -.->|Rust shell native| F2
    O_E -.->|tray on desktop only| F4
    O_E -.->|Android Studio + Xcode + signing| F5

    classDef opt fill:#e1f5e1,stroke:#2e7d32
    classDef tgt fill:#e3f2fd,stroke:#1565c0
    classDef feat fill:#fff3e0,stroke:#e65100
    class O_A,O_B,O_C,O_D,O_E opt
    class T1,T2,T3,T4,T5 tgt
    class F1,F2,F3,F4,F5 feat
```

**Key observations:**

1. **CLI spawn (F1) is binary by topology, not by packaging.** If the
   backend is co-resident with the UI (localhost), any option with a
   backend can spawn. On mobile native (iOS/Android sandbox), you *cannot*
   spawn arbitrary binaries — agent-shell mobile MUST be a thin client over
   SSE/WebSocket to a remote backend. This is a topology decision, not a
   Capacitor-vs-Tauri decision.
2. **Filesystem Access (F2) is the worst-supported feature.** Safari/iOS
   does not support `showDirectoryPicker()` and Apple has not committed to
   shipping it. PWA-only ships a partial story; Capacitor/Tauri native
   shells unlock full FS via plugins.
3. **PWA-only (Option B) is the best ROI for agent-shell** because it
   covers desktop browser, installed PWA, and (via a remote-backend
   topology) mobile-as-thin-client without touching app stores.

---

## 4. Shared-UI strategy

```mermaid
graph TB
    subgraph Core["@agent-shell/web-core - shared, ~80 percent of UI"]
        C1[Chat thread streaming]
        C2[AG-UI event renderer]
        C3[Tool-call display cards]
        C4[Settings modal]
        C5[Session list]
        C6[Theme tokens Tailwind + Radix]
    end

    subgraph DesktopShell["Desktop Shell - browser or PWA"]
        D1[Multi-pane layout chat plus file tree plus diff]
        D2[Monaco-based diff viewer]
        D3[Drag-drop file upload]
        D4[Keyboard-shortcut palette]
        D5[Optional Tauri tray hooks]
    end

    subgraph MobileShell["Mobile Shell - Capacitor or PWA on phone"]
        M1[Single-pane stack chat full-bleed]
        M2[Bottom-sheet for diff view]
        M3[Native share sheet]
        M4[Pull-to-refresh sessions list]
        M5[Capacitor plugins biometric, push, share]
    end

    subgraph Backend["Backend - location-flexible"]
        B1[Bun + Hono SSE server]
        B2[Spawns CLI agents]
        B3[Persists sessions JSONL v0.1, SQLite v0.2+]
    end

    C1 --> D1
    C1 --> M1
    C2 --> D1
    C2 --> M1
    C3 --> D1
    C3 --> M2
    C4 --> D1
    C4 --> M1
    C5 --> D1
    C5 --> M4
    C6 --> D1
    C6 --> M1

    D1 -.SSE EventSource.-> B1
    M1 -.SSE EventSource over HTTPS.-> B1

    B1 --> B2
    B1 --> B3

    classDef core fill:#e8f5e9,stroke:#1b5e20
    classDef desk fill:#e3f2fd,stroke:#0d47a1
    classDef mob fill:#fce4ec,stroke:#880e4f
    classDef back fill:#fff8e1,stroke:#f57f17
    class C1,C2,C3,C4,C5,C6 core
    class D1,D2,D3,D4,D5 desk
    class M1,M2,M3,M4,M5 mob
    class B1,B2,B3 back
```

**Strategy notes:**

- **Shared (~80%)**: chat thread, AG-UI event renderer, tool-call cards,
  settings, theme tokens. Pure-JSX components composed from Tailwind utilities
  and Radix primitives — they degrade gracefully across viewport sizes if you
  avoid layout assumptions like fixed widths.
- **Diverge — diff viewer**: Monaco on desktop is great; on mobile, a 600 px
  viewport with side-by-side diff is unusable. Use a unified-diff component
  on mobile (or punt to "view in desktop"). Screen-real-estate physics, not
  a packaging issue.
- **Diverge — file tree**: a 4-level tree in 360 px is awful. On mobile,
  replace with breadcrumb + flat current-dir list, or omit entirely (cwd
  selection becomes a recents-list).
- **Diverge — multi-pane layout**: desktop benefits from chat + file + diff
  side-by-side; mobile must be a navigation stack with bottom-sheets.
- **Use `@assistant-ui/react`'s composable primitives** (Radix-style — bring
  your own styles). This is exactly the pattern that lets the same component
  tree restyle for desktop vs mobile via Tailwind responsive prefixes
  (`md:` / `lg:`).

---

## 5. Reference-project deep-dives

### Capacitor + Ionic React (Capacitor 7, May 2026)

- **Maturity**: production-grade; Ionic team has shipped iOS/Android since
  2019. Performance: ~2.6 s startup, ~48 FPS animation.
- **Architecture**: takes any web app (React/Vue/Svelte/vanilla) and wraps
  it in a native WebView with a native plugin bridge for Camera, Filesystem,
  Geolocation, Push, etc. **First-class PWA + iOS + Android from one
  codebase.**
- **Desktop**: via the `@capacitor-community/electron` plugin (sustainable,
  actively maintained). Not first-party but works.
- **For agent-shell**: very low-friction wrapper for an existing React app.
  Killer caveat — mobile cannot spawn a CLI, so mobile means "remote
  backend," which is a v0.3+ topology, not a v0.2 packaging change. Plugin
  model is clean: drop in `@capacitor/filesystem`,
  `@capacitor/push-notifications`, `@capacitor/share` as needed.

### Tauri 2.0 (stable Aug 2024; mobile stable but limited as of May 2026)

- **Stable across desktop + mobile** in one framework — Windows / macOS /
  Linux / iOS / Android.
- **Mobile honest assessment** (from Tauri team's own messaging): "2.0 is
  *not* the mobile-as-first-class release." Many desktop plugins not ported
  to mobile. iOS physical-device dev requires Xcode tunneling — friction
  for cross-platform CI.
- **Sidecar model**: Tauri can bundle `externalBin` binaries (e.g.
  `agent-shell-server-x86_64-apple-darwin`) and spawn them via
  `Command.sidecar('name')` from JS. **This is how agent-shell-as-Tauri-app
  would ship the Bun server**: bundle the Bun-compiled binary, spawn it on
  app start, point the WebView at `localhost:PORT`.
- **For agent-shell**: Tauri shines on desktop; on mobile its appeal is
  weaker than Capacitor's. Cost: 3–5 k LOC of native shell code per
  area-f, plus signing pipelines on three OS plus two mobile stores.

### AionUI — desktop + mobile WebUI split

- **Architecture**: Electron + React desktop app. Desktop is the primary
  surface. **Mobile is via a WebUI served by the desktop instance** —
  accessible via QR code or password login, supporting LAN and cross-network
  access. Bot integrations (Telegram, Lark, DingTalk) extend "send command
  from phone" without a phone app.
- **Mobile is NOT a separate native app.** This is exactly the topology
  agent-shell should consider for v0.3: the desktop instance is the agent
  host, and the mobile experience is "open Safari/Chrome, hit the desktop's
  URL, optional install-as-PWA."
- **Lesson for agent-shell**: don't build a separate mobile app; serve a
  responsive PWA that works as a remote thin client to the same backend.

### CloudCLI (claudecodeui) — full PWA play

- **Open source (8.5 k stars, MIT)**, hosted SaaS at $7/mo. Pre-installs
  Claude Code, Cursor CLI, OpenAI Codex, Gemini CLI in isolated containers.
- **PWA-first**: standalone window, push notifications "even when browser
  is closed", offline fallback page, installable from Chrome address bar.
  **Mobile experience is core, not afterthought** — touch navigation, full
  feature parity on small screens.
- **Lesson for agent-shell**: CloudCLI is the existence proof that
  **PWA-only is sufficient for a credible cross-platform AI coding agent
  UX in 2026.** No Tauri, no Capacitor, no app store — just a service
  worker, a manifest, and responsive Tailwind.
- **Topology**: agents run in cloud containers (CloudCLI) or in an
  at-home server (claudecodeui self-host) — UI is purely a remote thin
  client. Same lesson AionUI teaches.

### NextChat (and the broader PWA-with-Next.js pattern)

- **Pattern**: web app manifest (`public/manifest.json`) + service worker
  (Serwist or `next-pwa`) + install-prompt handler. Standard, boring,
  works.
- **For Vite (which agent-shell uses)**: equivalent is `vite-plugin-pwa` —
  same outcome, ~50 LOC config.
- **iOS PWA capabilities (May 2026)**: Web Push works on iOS 16.4+
  (home-screen PWAs only); Badging API works on iPadOS 16.4+ but not
  Safari desktop; **File System Access API is unsupported on Safari/iOS
  and Apple has not committed to shipping it**. Origin Private File
  System works on Safari 15.2+.

### PWA capability matrix (May 2026)

| Capability | Chrome/Edge | Safari macOS | Safari iOS | Firefox |
|---|---|---|---|---|
| Service worker + manifest install | Yes | Yes | Yes (16.4+) | Yes |
| Web Push | Yes | Yes | Yes (16.4+, home-screen only) | Yes |
| File System Access (`showDirectoryPicker`) | Yes (86+) | **No** | **No** | No (in Origin Trial) |
| Origin Private File System | Yes | Yes (15.2+) | Yes (15.2+) | Yes |
| Badging API | Yes (Win/Mac PWA installed) | No | Yes (16.4+ iPadOS) | No |
| Web Share | Yes (mobile mostly) | Yes | Yes | No |

**Implication for agent-shell**: cwd selection on Safari/iOS via
`showDirectoryPicker` is **not viable**. Workarounds: (a) backend-side
filesystem access (Bun reads any path you tell it to — only the *picker*
UI is missing, so ask the user to type a path or pick from a recents
list); (b) on Capacitor/Tauri native shells, use the native filesystem
plugin.

---

## 6. Explicit answer — which packaging strategy for agent-shell?

**PWA-first, single codebase, defer everything else.**

The minimalism lens is decisive. agent-shell's principles are KISS, DRY,
lightness, decoupling. Tauri's 3–5 k LOC of native shell, three OS
notification modules, MSI/DMG/DEB/AppImage signing, and updater pipeline is
the *opposite* of those principles. Capacitor's iOS+Android+Xcode+Play Store
pipeline is heavier still.

The reference projects validate this directly:

- **AionUI** = desktop Electron + serve mobile as WebUI (no separate mobile
  app).
- **CloudCLI** = PWA-only, mobile-first by responsive design, no native shell.
- **VK area-f** = recommended dropping Tauri for installable PWA + npx CLI.

For an *experimental PoC* that doesn't yet know whether it has a mobile
audience, the right answer is **the option that keeps the most doors open
while shipping the least code**: PWA-only, with a clean separation between
web-core and (eventually) platform shells, so that **if** mobile demand
materializes, dropping in Capacitor is a 2-week task — not a re-architecture.

**Answer**: Option B (PWA-only) for v0.2, with hooks designed for Option F
(Hybrid: PWA primary + Capacitor wrapper later) when justified.

---

## 7. Decision

### Recommended for agent-shell v0.1 PoC

- **`bunx agent-shell`** opens the default browser to `http://localhost:PORT`.
  Done.
- No manifest, no service worker, no installer. The user is a developer with
  a browser tab. **This is not a limitation; it is the product at v0.1.**
- Single Tailwind responsive layout. Don't worry about mobile yet.

### Defer to v0.2+ (next ~2 weeks if/when v0.1 lands real users)

- **Add `vite-plugin-pwa`**: manifest + service worker, ~50 LOC + 2 PNG
  icons.
- **Add Web Push opt-in** (gated to "actual user request" — don't ship a
  notification permission prompt by default).
- **Verify responsive Tailwind breakpoints** for the chat surface — single-
  column on `<md`, two-pane on `>=md`. Free if `@assistant-ui/react`'s
  composable primitives are used as intended.
- **Document remote-backend topology** (point the PWA at a remote server
  URL) — this is the path to "mobile thin client" without writing a mobile
  app. AionUI/CloudCLI proof-of-pattern.
- **Refactor toward `@agent-shell/web-core`** — extract chat-thread, AG-UI
  renderer, settings. Makes Capacitor/Tauri wrap trivial later.

### Defer further to v0.3+ (re-evaluate when v0.2 has real demand signal)

- **Capacitor wrapper for iOS/Android.** Earns its keep ONLY if you observe
  users wanting native push on iOS, native share sheet, biometric auth, or
  App Store distribution. Until then, PWA-on-iOS via home-screen install
  covers the use case.
- **Tauri 2 desktop shim** (200-line variant from area-f). Earns its keep
  ONLY if users specifically demand tray/auto-launch and the npx workflow is
  friction. Most agent-shell users are devs — they live in terminals.
- **Native filesystem plugin** for cwd picker on mobile. Only needed if
  cwd-mode-on-mobile becomes a real workflow (probably won't).

### SKIP (do not build)

- **Tauri 2 unified desktop+mobile (Option E).** Mobile maturity gap +
  Rust+native-shell+three-stores complexity is the wrong bet for a PoC whose
  mobile demand is unproven. If unified-Rust ever wins, it's a v1.0 decision
  after Tauri mobile reaches feature parity (likely 2027+).
- **Electron desktop wrapper.** Heavier than Tauri shim, no upside over PWA
  install.
- **Native iOS/Android app store pipelines in v0.2.** Dev-time and ops cost
  dwarfs PoC value.
- **Custom WebView shell from scratch.** Solved problem; use Capacitor or
  Tauri if you ever need it.
- **Code signing / auto-updater infrastructure** (largest line items in
  area-f's "delete Tauri" math). Don't build what you can ship as a URL.

---

## Sources

- [Capacitor — Cross-Platform Native Runtime](https://capacitorjs.com/)
- [Capacitor PWA documentation](https://capacitorjs.com/docs/web/progressive-web-apps)
- [Capacitor Community Electron plugin](https://github.com/capacitor-community/electron)
- [Flutter vs React Native vs Capacitor vs Tauri 2026 — Oflight](https://www.oflight.co.jp/en/columns/flutter-rn-capacitor-tauri-overview-2026)
- [Capacitor vs Tauri performance benchmark](https://www.oflight.co.jp/en/columns/flutter-rn-capacitor-tauri-performance)
- [Tauri 2.0 stable release announcement](https://v2.tauri.app/blog/tauri-20/)
- [Tauri Mobile Plugin Development docs](https://v2.tauri.app/develop/plugins/develop-mobile/)
- [Tauri Embedding External Binaries (sidecar)](https://v2.tauri.app/develop/sidecar/)
- [Tauri vs Electron 2026 — Tech Insider](https://tech-insider.org/tauri-vs-electron-2026/)
- [AionUi GitHub repo](https://github.com/iOfficeAI/AionUi)
- [AionUi marketing site](https://aionui.com/)
- [CloudCLI / claudecodeui GitHub](https://github.com/siteboon/claudecodeui)
- [CloudCLI homepage](https://cloudcli.ai/)
- [PWA iOS Limitations & Safari Support 2026 — MagicBell](https://www.magicbell.com/blog/pwa-ios-limitations-safari-support-complete-guide)
- [Do PWAs Work on iOS 2026 — MobiLoud](https://www.mobiloud.com/blog/progressive-web-apps-ios)
- [PWA File System Access API — whatpwacando.today](https://whatpwacando.today/file-system/)
- [File System Access API browser support — TestMu/LambdaTest](https://www.testmuai.com/learning-hub/file-system-access-api-browser-support/)
- [MDN — Display badge on PWA app icon](https://developer.mozilla.org/en-US/docs/Web/Progressive_web_apps/How_to/Display_badge_on_app_icon)
- [Badging API — Chrome Status](https://chromestatus.com/feature/6068482055602176)
- [@assistant-ui/react npm](https://www.npmjs.com/package/@assistant-ui/react)
- [assistant-ui homepage](https://www.assistant-ui.com/)
- [Next.js PWA guides](https://nextjs.org/docs/app/guides/progressive-web-apps)
- VK Area F (application shell) — `docs/research/area-f-application-shell.md`
- VK Area C (runtime environment) — `docs/research/area-c-runtime-environment.md`
