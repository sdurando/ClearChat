import { useEffect, useState } from "react";
import { AGENT_UPDATE_SIGNAL, type AgentUpdate } from "../../shared/agent-update";
import { getDatabase } from "../../storage/db";

export function agentIntegrationAvailable() {
  return typeof chrome !== "undefined" && Boolean(chrome.runtime?.id && chrome.permissions?.request);
}

export function useAgentUpdates(enabled: boolean, projectId?: string) {
  const [updates, setUpdates] = useState<AgentUpdate[]>([]);
  useEffect(() => {
    if (!enabled || !agentIntegrationAvailable()) return;
    let active = true, revision = 0;
    const load = async () => {
      const request = ++revision;
      const db = await getDatabase();
      const rows = projectId ? [await db.get("agentUpdates", projectId)].filter(item => item !== undefined) : await db.getAll("agentUpdates");
      if (active && request === revision) setUpdates(rows);
    };
    const refresh = () => { void load().catch(() => undefined); };
    const changed = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area === "local" && changes[AGENT_UPDATE_SIGNAL]) refresh();
    };
    refresh();
    chrome.storage?.onChanged?.addListener(changed);
    return () => {
      active = false;
      chrome.storage?.onChanged?.removeListener(changed);
    };
  }, [enabled, projectId]);
  return enabled ? updates.filter(item => !projectId || item.id === projectId) : [];
}
