/**
 * AG-UI event types — placeholder for T1.
 *
 * The full AG-UI subset (TextMessageStart/Content/End, ToolCallStart/Args/End,
 * RunStarted/Finished, plus error/heartbeat) is defined in T3.
 * For now this file only ensures the `shared/` module is wired into both
 * tsconfigs so future imports do not require a build-system change.
 */
export type AgUiPlaceholder = { readonly _placeholder: true };
