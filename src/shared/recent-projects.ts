import type { ProjectSummary } from './project';

export function recentProjects(projects: readonly ProjectSummary[], lastUsed: ReadonlyMap<string, number>) {
  return [...projects].sort((a, b) =>
    (lastUsed.get(b.projectId) ?? 0) - (lastUsed.get(a.projectId) ?? 0) ||
    b.updatedAt - a.updatedAt || a.projectId.localeCompare(b.projectId)
  ).slice(0, 5);
}

export function homeRecentProjects(recent: readonly ProjectSummary[], columns: number) {
  return recent.slice(0, Math.max(3, columns));
}
