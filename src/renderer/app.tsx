import { subscribeScene } from '../shared/scene-subscription';
import { recentProjects } from '../shared/recent-projects';
import { pageLabels, type PageRequest, type StudioPage } from '../shared/navigation';
import { useLanguage } from './language';
import { lazy, Suspense, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import type { CameraPort } from './shot-preview';
import type { CameraView, DisplayedProject, ProjectSummary, StudioBridge } from '../shared/project';
import { ProjectList, type ProjectSort } from './project-list';
import { forgetCover } from './project-cover-cache';
import { readPreference, removePreference, savePreference } from './lib/preferences';
import { useStarActivity } from './use-star-activity';
import { HomePage } from './home-page';
import { Alert, AlertAction, AlertDescription } from './components/ui/alert';
import { Button } from './components/ui/button';
import { SidebarInset } from './components/ui/sidebar';
import { Spinner } from './components/ui/spinner';
import { StudioSidebar } from './sidebar';
import { WindowTabs } from './window-tabs';
import { initialView, projectOpenRequestPrefix, workbenchPage, workspaceView, type TabProject, type WorkspaceTab } from '../shared/workspace-tabs';

const CameraWorkspace = lazy(() => import('./camera-workspace').then(module => ({ default: module.CameraWorkspace })));
const AssetsPage = lazy(() => import('./assets-page'));
const SkillsPage = lazy(() => import('./skills-panel'));
const ApiPage = lazy(() => import('./plugins-page'));
const ModelViewport = lazy(() => import('./island/viewport'));
const Viewport = lazy(() => import('./viewport'));
const recentKey = (id: string) => 'studio.lastUsed.' + id;

declare global {
  interface Window { studio: StudioBridge }
}

function ProjectViewport({ project }: { project: DisplayedProject }) {
  const { t } = useLanguage();
  const [camera, setCamera] = useState<CameraView | null>();
  const [port, setPort] = useState<CameraPort | null>(null);
  useEffect(() => {
    let active = true;
    window.studio.readProjectCamera(project.projectId).catch(() => null).then(saved => {
      if (active) setCamera(saved);
    });
    return () => { active = false; };
  }, [project.projectId]);

  const loading = <div role="status" className="flex flex-1 items-center justify-center gap-2 bg-muted text-muted-foreground">
    <Spinner aria-hidden="true" />{t('viewport.loading')}
  </div>;
  const buildingEmptyScene = project.generating && !project.boxes.length && !project.assetInstances?.length;
  return <Suspense fallback={loading}>
    <CameraWorkspace project={project} port={port}>
      <Suspense fallback={loading}>
        {camera === undefined ? loading : project.island || project.modeling || buildingEmptyScene
          ? <ModelViewport project={project} initialCamera={camera} onCameraReady={setPort} />
          : <Viewport project={project} initialCamera={camera} onCameraReady={setPort} />}
      </Suspense>
    </CameraWorkspace>
  </Suspense>;
}

function PageMounted({ request }: { request: PageRequest }) {
  useEffect(() => { void window.studio.reportPageMounted(request); }, [request]);
  return null;
}

export function App({ requestedPage }: { requestedPage?: PageRequest }) {
  const { t } = useLanguage();
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [lastUsed, setLastUsed] = useState(() => new Map<string, number>());
  const lastVisit = useRef(0);
  const recent = useMemo(() => recentProjects(projects, lastUsed), [projects, lastUsed]);
  const [unavailableFiles, setUnavailableFiles] = useState<string[]>([]);
  const [projectSort, setProjectSort] = useState<ProjectSort>('default');
  const [view, dispatch] = useReducer(workspaceView, requestedPage?.page ?? 'home', initialView);
  const current = view.scene ?? (view.active ? 'projects' : view.page);
  const activeProjectId = view.scene?.projectId;
  useEffect(() => {
    if (activeProjectId) markUsed(activeProjectId);
  }, [activeProjectId]);
  const activeTab = view.tabs.find(tab => tab.key === view.active);
  const previousTabs = useRef(view.tabs);
  useEffect(() => {
    const closed = new Set(previousTabs.current.flatMap(tab => tab.project ? [tab.project.projectId] : []));
    for (const tab of view.tabs) if (tab.project) closed.delete(tab.project.projectId);
    for (const id of closed) void window.studio.forgetProjectTab(id).catch(console.warn);
    previousTabs.current = view.tabs;
  }, [view.tabs]);
  const previousRequest = useRef(requestedPage);
  useEffect(() => {
    if (requestedPage && previousRequest.current !== requestedPage) {
      dispatch({ type: 'page', page: requestedPage.page });
    }
    previousRequest.current = requestedPage;
  }, [requestedPage]);
  const [status, setStatus] = useState<'loading' | 'ready' | 'failed'>('loading');
  useStarActivity(projects, status === 'ready');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    let catalogChanged = false;
    const knownProjects = new Set<string>();
    let catalogReady = false;
    const subscription = subscribeScene(window.studio, (scene, summary, openedTab, background) => {
      if (summary) {
        if (catalogReady && !knownProjects.has(summary.projectId)) markUsed(summary.projectId);
        knownProjects.add(summary.projectId);
        catalogChanged = true;
        updateProject(summary);
      }
      dispatch({ type: 'scene', scene, openedTab, background });
    }, () => setStatus('failed'));
    const offSummary = window.studio.onProjectSummaryChanged(summary => {
      catalogChanged = true;
      updateProject(summary);
      dispatch({ type: 'renameProject', project: summary });
    });
    Promise.all([window.studio.listLocalProjects(), subscription.ready, window.studio.listUnavailableProjectFiles()]).then(([available, , unavailable]) => {
      if (!active) return;
      for (const project of available) knownProjects.add(project.projectId);
      catalogReady = true;
      setUnavailableFiles(unavailable);
      const saved = new Map<string, number>();
      for (const { projectId } of available) {
        const time = Number(readPreference(recentKey(projectId)));
        if (Number.isFinite(time) && time > 0) saved.set(projectId, time);
      }
      setLastUsed(previous => new Map([...saved, ...previous]));
      setProjects(previous => {
        const catalog = new Map(available.map(project => [project.projectId, project]));
        if (catalogChanged) for (const project of previous) catalog.set(project.projectId, project);
        return Array.from(catalog.values());
      });
      setStatus('ready');
    }).catch(() => { if (active) setStatus('failed'); });
    return () => { active = false; subscription.unsubscribe(); offSummary(); };
  }, [attempt]);

  function updateProject(summary: ProjectSummary) {
    setProjects(previous => {
      const index = previous.findIndex(item => item.projectId === summary.projectId);
      if (index === -1) return [summary, ...previous];
      const old = previous[index];
      if (old.revision === summary.revision && old.name === summary.name && old.objectCount === summary.objectCount && old.updatedAt === summary.updatedAt && old.sceneStatus === summary.sceneStatus) return previous;
      const updated = previous.slice();
      updated[index] = summary;
      return updated;
    });
  }

  function markUsed(id: string) {
    const time = Math.max(Date.now(), lastVisit.current + 1);
    lastVisit.current = time;
    savePreference(recentKey(id), String(time));
    setLastUsed(previous => new Map(previous).set(id, time));
  }

  async function open(project: TabProject, draftTabKey?: string) {
    if (view.scene?.projectId === project.projectId) return true;
    const requestId = projectOpenRequestPrefix + crypto.randomUUID();
    dispatch({ type: 'openProject', project, requestId, draftTabKey });
    try {
      await window.studio.openProject(project.projectId, undefined, requestId);
      return true;
    } catch {
      dispatch({ type: 'openProjectFailed', requestId });
      const [available, unavailable] = await Promise.all([
        window.studio.listLocalProjects().catch(() => null),
        window.studio.listUnavailableProjectFiles().catch(() => null)
      ]);
      if (available && !available.some(item => item.projectId === project.projectId)) {
        setProjects(previous => previous.filter(item => item.projectId !== project.projectId));
      }
      if (unavailable) setUnavailableFiles(unavailable);
      return false;
    }
  }

  useEffect(() => window.studio.onProjectDeleted(forgetDeletedProject), []);
  function deleteProject(id: string) { return window.studio.deleteProject(id); }
  function forgetDeletedProject(id: string) {
    dispatch({ type: 'deleteProject', projectId: id });
    forgetCover(id);
    removePreference(recentKey(id));
    setLastUsed(previous => {
      const next = new Map(previous);
      next.delete(id);
      return next;
    });
    setProjects(previous => previous.filter(project => project.projectId !== id));
  }

  async function showPage(action: { type: 'page'; page: StudioPage } | { type: 'draft'; key: string }) {
    dispatch(action);
    try {
      await window.studio.closeProject();
      return true;
    } catch {
      setStatus('failed');
      return false;
    }
  }

  function navigate(page: StudioPage) {
    return showPage({ type: 'page', page });
  }

  function selectTab(tab?: WorkspaceTab) {
    if (!tab) return navigate(workbenchPage(view));
    return tab.project ? open(tab.project) : showPage({ type: 'draft', key: tab.key });
  }

  async function closeTab(tab: WorkspaceTab) {
    if (view.active === tab.key) {
      const index = view.tabs.findIndex(item => item.key === tab.key);
      if (!await selectTab(view.tabs[index + 1] ?? view.tabs[index - 1])) return;
    }
    dispatch({ type: 'remove', key: tab.key });
  }

  const titlebar = <WindowTabs tabs={view.tabs} page={workbenchPage(view)} active={view.active}
    onSelect={selectTab}
    onClose={tab => { void closeTab(tab).catch(() => setStatus('failed')); }}
    onNew={() => { void showPage({ type: 'draft', key: crypto.randomUUID() }); }} />;
  const sidebar = <StudioSidebar recent={recent} current={view.scene ?? activeTab?.project ?? current}
    onNavigate={navigate} onOpen={open} onDelete={deleteProject} />;
  if (typeof current !== 'string') return <>
    {titlebar}
    {sidebar}
    <SidebarInset className="@container relative isolate overflow-hidden">
      <ProjectViewport key={current.projectId} project={current} />
    </SidebarInset>
  </>;

  const project = activeTab?.project;
  if (project) return <>
    {titlebar}
    {sidebar}
    <SidebarInset className="items-center justify-center bg-muted p-6">
      {activeTab?.openFailed
        ? <Alert variant="destructive" className="w-auto">
            <AlertDescription>
              {t('projects.openFailed')}
            </AlertDescription>
            <AlertAction><Button variant="outline" size="xs" onClick={() => void open(project)}>
              {t('common.retry')}
            </Button></AlertAction>
          </Alert>
        : <div role="status" className="flex items-center gap-2 text-muted-foreground">
            <Spinner aria-hidden="true" />{t('projects.opening')}
          </div>}
    </SidebarInset>
  </>;

  const mounted = requestedPage && current === requestedPage.page ? <PageMounted request={requestedPage} /> : null;
  return <>
    {titlebar}
    {sidebar}
    {current === 'home' && <><HomePage ready={status === 'ready'} recent={recent} onOpen={open} onDelete={deleteProject}
      onNavigate={navigate} />{mounted}</>}
    {current === 'projects' && <><ProjectList key={view.active ?? 'projects'} projects={projects} unavailableFiles={unavailableFiles} loading={status === 'loading'} failed={status === 'failed'}
      onRetry={() => { setStatus('loading'); setAttempt(value => value + 1); }}
      sort={projectSort} onSortChange={setProjectSort} draftTabKey={view.active ?? undefined}
      onOpen={project => open(project, view.active ?? undefined)} onDelete={deleteProject} />{mounted}</>}
    {(current === 'plugins' || current === 'api' || current === 'assets') && <Suspense fallback={<SidebarInset aria-busy="true" aria-label={t(pageLabels[current])} className="items-center justify-center"><Spinner /></SidebarInset>}>
      {current === 'assets' ? <AssetsPage /> : current === 'plugins' ? <SkillsPage /> : <ApiPage />}{mounted}
    </Suspense>}
  </>;
}
