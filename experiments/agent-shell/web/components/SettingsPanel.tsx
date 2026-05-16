// VIB-161 — Settings panel. Foundation for future user-facing
// preferences. v1 ships the surface (Radix Dialog) + persistence
// (`useSettings` → localStorage) + ONE working toggle (chat density)
// so the end-to-end wiring is proven before per-setting issues land.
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
              data-testid="settings-section-appearance"
            >
              <h3 className="settings-panel-section-title">Appearance</h3>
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

// Placeholder density toggle. The actual rendering pass that consumes
// `chatDensity` ships in VIB-162; for now this control just round-trips
// the value through `localStorage` so the panel infra is validated
// end-to-end. The label intentionally mentions VIB-162 so the next dev
// knows where the visual change lives.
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
        <option value="compact">Compact</option>
      </select>
      <span className="settings-panel-field-hint">
        Visual effect lands in VIB-162; this control already persists
        your choice so the wiring is proven.
      </span>
    </label>
  );
}
