import { AGENT_UPDATE_SIGNAL, type AgentUpdate } from "../shared/agent-update";
import { getDatabase } from "./db";

export async function updateAgentState(id: string, change: (current?: AgentUpdate) => AgentUpdate | undefined) {
  const tx = (await getDatabase()).transaction("agentUpdates", "readwrite");
  const current = await tx.store.get(id);
  const next = change(current);
  if (next !== current && next) await tx.store.put(next);
  await tx.done;
  if (next !== current) await notifyAgentUpdates();
  return next;
}

export async function notifyAgentUpdates() {
  if (typeof chrome !== "undefined") await chrome.storage?.local?.set({ [AGENT_UPDATE_SIGNAL]: crypto.randomUUID() }).catch(() => undefined);
}
