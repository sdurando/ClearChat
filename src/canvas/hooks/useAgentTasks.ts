import { useEffect, useState } from "react";
import { AGENT_TASK_SIGNAL, type AgentTask } from "../../shared/agent-task";
import { getDatabase } from "../../storage/db";

interface AgentTaskState {
  projectId?: string;
  tasks: AgentTask[];
  repositories: Map<string, string>;
}

const EMPTY_REPOSITORIES = new Map<string, string>();

export function useAgentTasks(enabled: boolean, projectId?: string) {
  const [state, setState] = useState<AgentTaskState>({ tasks: [], repositories: EMPTY_REPOSITORIES });

  useEffect(() => {
    if (!enabled) return;
    let active = true;
    let revision = 0;
    const load = async () => {
      const request = ++revision;
      const db = await getDatabase();
      if (projectId) {
        const [binding, tasks] = await Promise.all([
          db.get("agentTaskRepositories", projectId),
          db.getAllFromIndex("agentTasks", "by-project", projectId),
        ]);
        if (!active || request !== revision) return;
        const repositories = new Map<string, string>();
        if (binding?.repository) repositories.set(projectId, binding.repository);
        setState({ projectId, tasks: tasks.sort((a, b) => b.createdAt - a.createdAt), repositories });
        return;
      }
      const [bindings, tasks] = await Promise.all([
        db.getAll("agentTaskRepositories"),
        db.getAll("agentTasks"),
      ]);
      if (!active || request !== revision) return;
      setState({
        projectId: undefined,
        tasks: tasks.sort((a, b) => b.createdAt - a.createdAt),
        repositories: new Map(bindings.map(item => [item.projectId, item.repository])),
      });
    };
    const refresh = () => { void load().catch(() => undefined); };
    const changed = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area === "local" && changes[AGENT_TASK_SIGNAL]) refresh();
    };
    refresh();
    const storageEvents = typeof chrome !== "undefined" ? chrome.storage?.onChanged : undefined;
    storageEvents?.addListener(changed);
    return () => {
      active = false;
      storageEvents?.removeListener(changed);
    };
  }, [enabled, projectId]);

  if (!enabled || (projectId && state.projectId !== projectId)) {
    return { tasks: [] as AgentTask[], repositories: EMPTY_REPOSITORIES, repository: "" };
  }
  return {
    tasks: state.tasks,
    repositories: state.repositories,
    repository: projectId ? state.repositories.get(projectId) ?? "" : "",
  };
}
