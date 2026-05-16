// VIB-174 — React context bridging the VK live co-drive hook fields
// (vkLive flag + respondToApproval callback) to deeply-nested components
// like `ToolCard`. The alternative — threading the callback through
// assistant-ui's `MessagePartComponentProps` — would require touching
// every render layer; a context is the lighter touch.
//
// Pure UX wiring; no logic lives here. Co-located with the provider so
// the component and its hook are read together; the `react-refresh/
// only-export-components` rule is disabled here intentionally because
// the dev-server HMR cost of a remount on context shape change is
// acceptable for this experiment surface.

/* eslint-disable react-refresh/only-export-components */

import { createContext, useContext, type ReactNode } from 'react';
import type {
  VkApprovalOutcome,
} from './useAgentShellRuntime.ts';

export interface VkLiveContextValue {
  vkLive: boolean;
  respondToApproval: (
    approvalId: string,
    outcome: VkApprovalOutcome,
    executionProcessId: string,
  ) => void | Promise<void>;
}

const VkLiveContext = createContext<VkLiveContextValue>({
  vkLive: false,
  respondToApproval: async () => undefined,
});

export function VkLiveProvider({
  value,
  children,
}: {
  value: VkLiveContextValue;
  children: ReactNode;
}) {
  return <VkLiveContext.Provider value={value}>{children}</VkLiveContext.Provider>;
}

export function useVkLive(): VkLiveContextValue {
  return useContext(VkLiveContext);
}
