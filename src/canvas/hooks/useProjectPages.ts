import { useEffect, useState } from "react";
import { PROJECT_PAGE_SIGNAL, type ProjectPage, type ProjectPageRun, type ProjectPageSignal } from "../../shared/project-pages";
import { getProjectPageRun, listProjectPages } from "../../storage/project-pages";

export interface ProjectPageGroup {
  latest: ProjectPage;
  versions: ProjectPage[];
}

export function groupProjectPageVersions(pages: readonly ProjectPage[]): ProjectPageGroup[] {
  const byId = new Map(pages.map(page => [page.id, page]));
  const superseded = new Set(pages.map(page => page.previousId).filter((id): id is string => Boolean(id && byId.has(id))));
  const heads = pages.filter(page => !superseded.has(page.id));
  const used = new Set<string>();
  const groups: ProjectPageGroup[] = [];
  for (const head of heads) {
    const chain: ProjectPage[] = [];
    let current: ProjectPage | undefined = head;
    while (current && !used.has(current.id)) {
      used.add(current.id);
      chain.push(current);
      current = current.previousId ? byId.get(current.previousId) : undefined;
    }
    if (chain.length) groups.push({ latest: chain[0], versions: chain });
  }
  for (const page of pages) {
    if (!used.has(page.id)) groups.push({ latest: page, versions: [page] });
  }
  return groups.sort((a, b) => b.latest.updatedAt - a.latest.updatedAt || b.latest.version - a.latest.version);
}

const EMPTY_PAGES: ProjectPage[] = [];

export function useProjectPages(enabled: boolean, projectId?: string) {
  const [state, setState] = useState<{ projectId?: string; pages: ProjectPage[]; run?: ProjectPageRun }>({
    pages: EMPTY_PAGES,
  });

  useEffect(() => {
    if (!enabled || !projectId) return;
    let live = true;
    let revision = 0;
    const load = async () => {
      const request = ++revision;
      const [pages, run] = await Promise.all([
        listProjectPages(projectId),
        getProjectPageRun(projectId),
      ]);
      if (live && request === revision) setState({ projectId, pages, run });
    };
    const refresh = () => { void load().catch(() => undefined); };
    const changed = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area !== "local" || !changes[PROJECT_PAGE_SIGNAL]) return;
      const signal = changes[PROJECT_PAGE_SIGNAL].newValue as ProjectPageSignal | undefined;
      if (!signal?.projectId || signal.projectId === projectId) refresh();
    };
    if (typeof chrome !== "undefined") chrome.storage?.onChanged?.addListener(changed);
    refresh();
    return () => {
      live = false;
      revision++;
      if (typeof chrome !== "undefined") chrome.storage?.onChanged?.removeListener(changed);
    };
  }, [enabled, projectId]);

  return enabled && state.projectId === projectId
    ? { pages: state.pages, run: state.run }
    : { pages: EMPTY_PAGES, run: undefined };
}
