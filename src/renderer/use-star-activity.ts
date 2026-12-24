import { useEffect, useRef } from 'react';
import type { ProjectSummary } from '../shared/project';
import { recordActiveDay, recordExport, recordProjects } from './star-invitation';

export function useStarActivity(projects: ProjectSummary[], ready: boolean) {
  const previous = useRef<ProjectSummary[]>(undefined);
  useEffect(() => {
    if (!ready) {
      previous.current = undefined;
      return;
    }
    recordProjects(projects, previous.current);
    previous.current = projects;
  }, [projects, ready]);

  useEffect(() => {
    function active() {
      if (!document.hidden && document.hasFocus()) recordActiveDay();
    }
    active();
    const unsubscribe = window.studio.onVideoExport(recordExport);
    window.addEventListener('focus', active);
    window.addEventListener('pointerdown', active, true);
    window.addEventListener('keydown', active, true);
    return () => {
      unsubscribe();
      window.removeEventListener('focus', active);
      window.removeEventListener('pointerdown', active, true);
      window.removeEventListener('keydown', active, true);
    };
  }, []);
}
