// VIB-149 — Thread rename dialog (A1 §A.12). assistant-ui v0.14 has no
// `Rename` primitive — this is the cheapest custom addition on the
// VIB-143 build list (~XS).
//
// Contract:
//   • PATCH /api/sessions/:id with { name: trimmed string, 1..100 chars }.
//   • Server appends a `session_renamed` JSONL entry; the session
//     summarizer picks up the latest name on next list.
//   • Reject empty / control-character / over-length names client-side
//     to give faster feedback; server enforces the same boundary.
//
// Trigger: rendered as a pencil-button inside the session picker row.
// The picker passes a `name | undefined` (falls back to cwd in display)
// and a callback to refresh the row after a successful rename.

import { useCallback, useEffect, useRef, useState } from 'react';

const MAX_NAME_LEN = 100;
// Mirror the server-side control-char filter so client-side validation
// gives the same verdict — the user sees a clean reject before submit.
// (`no-control-regex` is silenced because the explicit purpose IS to
// reject low-ascii control bytes.)
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS_RE = /[\u0000-\u001F\u007F]/;

export interface RenameDialogProps {
  sessionId: string;
  initialName: string | undefined;
  // Suggested name shown as a placeholder + pre-fill when `initialName`
  // is missing — usually the session cwd so the user has something to
  // start from. Optional; absent ⇒ empty input.
  suggested?: string;
  open: boolean;
  onClose: () => void;
  onRenamed: (name: string) => void;
}

export function RenameDialog({
  sessionId,
  initialName,
  suggested,
  open,
  onClose,
  onRenamed,
}: RenameDialogProps) {
  const [value, setValue] = useState<string>(initialName ?? suggested ?? '');
  const [error, setError] = useState<string | undefined>();
  const [submitting, setSubmitting] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);

  // Focus the input on open. We deliberately do NOT setState here for
  // re-seeding `value`/`error`/`submitting` — callers reset state by
  // unmounting/remounting the dialog (the SessionPicker passes a
  // `key={renameTarget.id}` so a different target gives a fresh
  // instance). That preserves the project's strict
  // `react-hooks/set-state-in-effect` rule.
  useEffect(() => {
    if (!open) return;
    queueMicrotask(() => inputRef.current?.focus());
  }, [open]);

  // Escape to close.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const submit = useCallback(async () => {
    const trimmed = value.trim();
    if (!trimmed) {
      setError('Name cannot be empty.');
      return;
    }
    if (trimmed.length > MAX_NAME_LEN) {
      setError(`Name is too long (max ${MAX_NAME_LEN}).`);
      return;
    }
    if (CONTROL_CHARS_RE.test(trimmed)) {
      setError('Name contains invalid characters.');
      return;
    }
    setSubmitting(true);
    setError(undefined);
    try {
      const res = await fetch(`/api/sessions/${sessionId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: trimmed }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => undefined)) as
          | { error?: string }
          | undefined;
        throw new Error(body?.error ?? `HTTP ${res.status}`);
      }
      onRenamed(trimmed);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setSubmitting(false);
    }
  }, [value, sessionId, onRenamed, onClose]);

  if (!open) return null;

  return (
    <div
      className="rename-dialog-overlay"
      data-testid="rename-dialog-overlay"
      role="presentation"
      onClick={onClose}
    >
      <div
        className="rename-dialog"
        data-testid="rename-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="Rename session"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="rename-dialog-header">
          <h2 className="rename-dialog-title">Rename session</h2>
          <button
            type="button"
            className="rename-dialog-close"
            onClick={onClose}
            aria-label="Close rename dialog"
            data-testid="rename-dialog-close"
          >
            ×
          </button>
        </header>
        <form
          className="rename-dialog-body"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <label className="rename-dialog-field">
            <span className="rename-dialog-field-label">name</span>
            <input
              ref={inputRef}
              type="text"
              className="rename-dialog-input"
              value={value}
              onChange={(e) => {
                setValue(e.target.value);
                if (error) setError(undefined);
              }}
              maxLength={MAX_NAME_LEN}
              spellCheck
              data-testid="rename-dialog-input"
              placeholder={suggested}
              autoComplete="off"
              autoCapitalize="off"
              autoCorrect="off"
            />
          </label>
          {error && (
            <p className="rename-dialog-error err" data-testid="rename-dialog-error">
              {error}
            </p>
          )}
          <div className="rename-dialog-actions">
            <button
              type="button"
              className="rename-dialog-cancel"
              onClick={onClose}
              disabled={submitting}
              data-testid="rename-dialog-cancel"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="rename-dialog-submit"
              disabled={submitting || !value.trim()}
              data-testid="rename-dialog-submit"
            >
              {submitting ? 'Saving…' : 'Save'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
