import type { AgentConnection } from './project';

export const homeAgents = ['Codex', 'Claude Code', 'WorkBuddy'] as const;
export type HomeAgent = typeof homeAgents[number];
export type AgentSetup = 'configured' | 'missing' | 'unavailable' | 'unknown';
export type HomeAgentSetup = Record<HomeAgent, AgentSetup>;

export function agentStatus(name: HomeAgent, setup: AgentSetup | undefined, live?: AgentConnection) {
  if (live?.state === 'connected') return 'online';
  if (live?.state === 'connecting') return 'connecting';
  if (!setup) return 'checking';
  // A WorkBuddy registration by itself does not confirm connector trust.
  if (setup === 'configured' && name === 'WorkBuddy') return 'authorize';
  return setup;
}
