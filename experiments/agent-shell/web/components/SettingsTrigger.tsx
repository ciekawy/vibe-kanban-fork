// VIB-161 — header gear icon that opens the SettingsPanel. Lives in
// the shell header next to the existing model/effort selectors and
// session picker toggle. The visual is intentionally close to the
// `.session-picker-toggle` button so the header reads as a coherent
// set of utility controls rather than a parade of one-off buttons.

import { useState } from 'react';
import { SettingsPanel } from './SettingsPanel';

export function SettingsTrigger() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        className="settings-trigger"
        onClick={() => setOpen(true)}
        aria-label="Open settings"
        title="Settings"
        data-testid="settings-trigger"
      >
        <span className="settings-trigger-icon" aria-hidden="true">
          ⚙
        </span>
        <span className="settings-trigger-label">Settings</span>
      </button>
      <SettingsPanel open={open} onOpenChange={setOpen} />
    </>
  );
}
