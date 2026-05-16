// VIB-161 — Settings panel. Foundation for future user-facing
// preferences. v1 shipped the surface (Radix Dialog) + persistence
// (`useSettings` → localStorage) + ONE wired toggle (chat density).
// VIB-162 — the chat density toggle now drives the actual rendering
// via `<body data-density="...">` + CSS density tokens at :root.
//
// Surface adaptation:
//   - Desktop (≥768px): centered modal anchored at the viewport center.
//   - Mobile (<768px): full-viewport slide-up sheet that pins to the
//     bottom of the screen — implemented as a CSS-only switch via
//     `@media (max-width: 767px)` so the same React tree renders in
//     both modes. No JS-side viewport branching.
//
// We use Radix's headless `Dialog` primitive for focus trap, `Esc`
// dismissal, outside-click handling, scroll-lock, and the
// `role="dialog"` + aria-modal wiring. No theming surface to reconcile
// with existing CSS — every visual rule is local to the
// `.settings-panel-*` namespace.

import * as Dialog from '@radix-ui/react-dialog';
import { useSettings, type ChatDensity } from '../runtime/settings.ts';

export interface SettingsPanelProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function SettingsPanel({ open, onOpenChange }: SettingsPanelProps) {
  const { settings, set } = useSettings();

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay
          className="settings-panel-overlay"
          data-testid="settings-panel-overlay"
        />
        <Dialog.Content
          className="settings-panel"
          data-testid="settings-panel"
          aria-describedby={undefined}
        >
          <header className="settings-panel-header">
            <Dialog.Title className="settings-panel-title">
              Settings
            </Dialog.Title>
            <Dialog.Close asChild>
              <button
                type="button"
                className="settings-panel-close"
                aria-label="Close settings"
                data-testid="settings-panel-close"
              >
                ×
              </button>
            </Dialog.Close>
          </header>
          <div className="settings-panel-body">
            <section
              className="settings-panel-section"
              data-testid="settings-section-display"
            >
              <h3 className="settings-panel-section-title">Display</h3>
              <ChatDensityField
                value={settings.chatDensity}
                onChange={(v) => set('chatDensity', v)}
              />
              <p className="settings-panel-section-hint">
                More settings (theme, model defaults, …) arrive in
                follow-up releases. Your changes are saved
                automatically and persist across reloads in this
                browser.
              </p>
            </section>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

// Chat density toggle. Persists via `useSettings` (localStorage) and
// drives `<body data-density="...">` from `App` (VIB-162). The CSS
// density tokens at `:root` flip on the `[data-density="compact"]`
// selector — see `web/style.css` § VIB-162.
function ChatDensityField({
  value,
  onChange,
}: {
  value: ChatDensity;
  onChange: (v: ChatDensity) => void;
}) {
  return (
    <label className="settings-panel-field">
      <span className="settings-panel-field-label">Chat density</span>
      <select
        className="settings-panel-field-select"
        value={value}
        onChange={(e) => onChange(e.target.value as ChatDensity)}
        data-testid="settings-field-chat-density"
      >
        <option value="normal">Normal</option>
        <option value="compact">Compact (~−15% text)</option>
      </select>
      <span className="settings-panel-field-hint">
        Compact mode shrinks chat text and button chrome by about 15%
        for a tighter, denser surface — useful on small or split
        screens. Toggle takes effect immediately.
      </span>
    </label>
  );
}
