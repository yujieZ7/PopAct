import { useLanguage } from './language';
import { memo, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ProjectSummary } from '../shared/project';
import { homeRecentProjects } from '../shared/recent-projects';
import { ChevronRight, ImageIcon, FileInputIcon, PlusIcon, Trash2Icon } from 'lucide-react';
import { Alert, AlertAction, AlertDescription } from './components/ui/alert';
import { SidebarInset } from './components/ui/sidebar';
import { Spinner } from './components/ui/spinner';
import { Button } from './components/ui/button';
import { Select } from './components/ui/select';
import { ProjectGallery } from './project-gallery';
import { ProjectCover } from './project-cover';
import { projectDisplayName, projectUpdateLabel } from './project-display';
import { CreateProjectDialog } from './create-project-dialog';
import { DeleteProjectDialog } from './delete-project-dialog';
import { InlineProjectName } from './inline-project-name';
import { CardSelectionMark, useCardSelection, WorkspaceBatchActions } from './workspace-batch-actions';
import { WorkspacePageHeader } from './workspace-page-header';
import { WorkspaceSearch } from './workspace-search';
import { WorkspaceCardMenu } from './workspace-card-menu';
import { ViewportTooltip } from './viewport-controls/viewport-tooltip';
import { useCardClock } from './use-card-clock';

export type ProjectSort = 'default' | 'name';

interface ProjectListProps {
  draftTabKey?: string;
  projects: ProjectSummary[];
  unavailableFiles: string[];
  sort: ProjectSort;
  onSortChange: (sort: ProjectSort) => void;
  loading: boolean;
  failed: boolean;
  onRetry: () => void;
  onOpen: (project: ProjectSummary) => void;
  onDelete: (id: string) => Promise<void>;
}

type DeleteTarget = { projects: ProjectSummary[]; trigger: HTMLButtonElement };

function ProjectCoverStatus({ sceneStatus }: Pick<ProjectSummary, 'sceneStatus'>) {
  const { t } = useLanguage();
  if (!sceneStatus) return null;
  return <div className="pointer-events-none absolute top-2 left-2 z-1 flex max-w-[calc(100%-1rem)] flex-col items-start gap-1">
    <span className="rounded bg-card px-2 py-1 text-xs text-card-foreground">
      {t(sceneStatus === 'generating' ? 'projects.sceneGenerating' : 'projects.sceneGenerated')}
      {sceneStatus === 'generating' && <span aria-hidden="true" className="build-task-dots inline-block font-mono">...</span>}
    </span>
  </div>;
}

const ProjectCard = memo(function ProjectCard({ project, name, updatedLabel, selected, onToggle, onOpen, onGallery, onRequestDelete }: {
  onGallery: (id: string) => void;
  updatedLabel: string;
  selected?: boolean;
  onToggle?: (id: string) => void;
  project: ProjectSummary; name: string; onOpen: ProjectListProps['onOpen']; onRequestDelete: (target: DeleteTarget) => void;
}) {
  const { t } = useLanguage();
  return <li data-selected={selected || undefined} className="relative min-w-0 rounded-2xl border bg-card p-2.5 transition-colors hover:border-ring data-selected:border-primary data-selected:ring-1 data-selected:ring-primary">
    <button type="button" className="absolute z-0 inset-0 cursor-pointer rounded-2xl outline-none focus-visible:ring-2 focus-visible:ring-ring"
      aria-pressed={selected} aria-label={t(selected === undefined ? 'projects.openNamed' : 'projects.selectNamed', { name })}
      onClick={() => selected === undefined ? onOpen(project) : onToggle?.(project.projectId)} />
    <div className="pointer-events-none relative">
      <ProjectCover projectId={project.projectId} />
      <ProjectCoverStatus sceneStatus={project.sceneStatus} />
    </div>
    {selected !== undefined && <CardSelectionMark selected={selected} />}
    <div className="workspace-card-info mt-2 px-1">
      {selected === undefined ? <InlineProjectName project={project} placement="card" />
        : <span title={name} className="line-clamp-2 text-sm font-bold wrap-break-word">{name}</span>}
      <p className="pointer-events-none text-xs text-muted-foreground">{t('projects.partCount', { count: project.objectCount })}</p>
      <time className="pointer-events-none text-xs tabular-nums text-muted-foreground" dateTime={new Date(project.updatedAt).toISOString()}>{updatedLabel}</time>
      {selected === undefined && <WorkspaceCardMenu name={name} actions={[
        { label: t('render.gallery'), icon: ImageIcon, onSelect: () => onGallery(project.projectId) },
        { label: t('assets.delete'), icon: Trash2Icon, destructive: true,
          onSelect: trigger => onRequestDelete({ projects: [project], trigger }) }
      ]} />}
    </div>
  </li>;
});

export function ProjectList({ projects, unavailableFiles, sort, onSortChange, loading, failed, onRetry, onOpen, onDelete, draftTabKey }: ProjectListProps) {
  const { t, language } = useLanguage();
  const [galleryProject, setGalleryProject] = useState('');
  const [query, setQuery] = useState('');
  const [creatingProject, setCreatingProject] = useState(false);
  const [importState, setImportState] = useState<'idle' | 'importing' | 'failed'>('idle');
  const timestamps = useMemo(() => projects.map(project => project.updatedAt), [projects]);
  const now = useCardClock(timestamps);
  const [deleteTarget, setDeleteTarget] = useState<DeleteTarget | null>(null);
  const selection = useCardSelection();
  const { selectedIds, setSelectedIds, toggleCard } = selection;
  const term = useDeferredValue(query.trim().toLocaleLowerCase(language));
  const catalog = useMemo(() => {
    const entries = projects.map(project => {
      const name = projectDisplayName(project, t);
      return { project, name, localized: name.toLocaleLowerCase(language), original: project.name.toLocaleLowerCase(language) };
    });
    if (sort === 'name') entries.sort((a, b) => a.name.localeCompare(b.name, language));
    else entries.sort((a, b) => b.project.updatedAt - a.project.updatedAt);
    return entries;
  }, [projects, language, sort, t]);
  const matches = useMemo(() => term
    ? catalog.filter(item => item.localized.includes(term) || item.original.includes(term))
    : catalog, [catalog, term]);
  const selectedProjects = selectedIds ? projects.filter(project => selectedIds.has(project.projectId)) : [];
  async function importFile() {
    setImportState('importing');
    try {
      await window.studio.importProjectFile(draftTabKey);
      setImportState('idle');
    } catch {
      setImportState('failed');
    }
  }

  const projectActions = !selectedIds && <div className="flex items-center gap-2">
    <ViewportTooltip label={t('projects.importFileHint')}>
      <Button variant="outline" className="@max-[52rem]:size-9 @max-[52rem]:p-0"
        aria-label={t('projects.importFile')} disabled={loading || failed || importState === 'importing'} onClick={importFile}>
        {importState === 'importing' ? <Spinner /> : <FileInputIcon />}
        <span className="hidden @min-[52rem]:inline">{t('projects.importFile')}</span>
      </Button>
    </ViewportTooltip>
    <CreateProjectDialog open={creatingProject} onOpenChange={setCreatingProject} draftTabKey={draftTabKey}
      trigger={<Button disabled={loading || failed}><PlusIcon aria-hidden="true" data-icon="inline-start" />{t('projects.new')}</Button>} />
  </div>;
  const listActions = <>
    <WorkspaceSearch label={t('projects.search')} value={query} onChange={setQuery} className="mr-auto w-[18.5rem] min-w-28" />
    <Select<ProjectSort> className="cursor-pointer border-transparent text-muted-foreground"
      label={t('projects.sort')} value={sort} onChange={onSortChange}
      items={[{ value: 'default', label: t('projects.recentFirst') }, { value: 'name', label: t('projects.name') }]} />
    <WorkspaceBatchActions variant="ghost" selection={selection}
      visibleIds={matches.map(({ project }) => project.projectId)}
      selectedCount={selectedProjects.length} countLabel={t('projects.selectedCount', { count: selectedProjects.length })}
      disabled={loading || failed} hasItems={!!projects.length}
      onDelete={trigger => setDeleteTarget({ projects: selectedProjects, trigger })} />
  </>;

  return <SidebarInset className="workspace-page workspace-list-page block">
    <WorkspacePageHeader
      title={loading || failed ? t('navigation.allProjects') : t('projects.titleWithCount', { count: projects.length })}
      description={t('projects.description')}
      actions={projectActions} listActions={listActions} />
    {importState === 'failed' && <Alert variant="destructive" className="mb-4">
      <AlertDescription>{t('projects.importFailed')}</AlertDescription>
    </Alert>}
    {loading ? <p role="status" className="flex items-center gap-2 text-muted-foreground">
      <Spinner aria-hidden="true" />{t('projects.loading')}
    </p> : failed ? <Alert variant="destructive">
      <AlertDescription>{t('projects.loadFailed')}</AlertDescription>
      <AlertAction><Button variant="outline" size="xs" onClick={onRetry}>{t('common.retry')}</Button></AlertAction>
    </Alert> : <>
      {unavailableFiles.length > 0 && <Alert className="mb-4">
        <AlertDescription>
          {t('scene.unavailableProjectFiles')}
          <ul className="mt-1 list-disc ps-5 break-all">{unavailableFiles.map(path => <li key={path}>{path}</li>)}</ul>
        </AlertDescription>
      </Alert>}
      {matches.length ? <ul className="workspace-card-grid">
        {matches.map(({ project, name }) => <ProjectCard key={project.projectId} project={project} name={name}
          updatedLabel={projectUpdateLabel(project.updatedAt, now, language, t)}
          selected={selectedIds?.has(project.projectId)} onToggle={toggleCard}
          onOpen={onOpen} onGallery={setGalleryProject} onRequestDelete={setDeleteTarget} />)}
      </ul> : <p role="status">{projects.length === 0 ? t('projects.empty') : <>
        {t('projects.noMatches')} <Button variant="outline" size="sm" onClick={() => setQuery('')}>{t('projects.clearSearch')}</Button>
      </>}</p>}
    </>}
    {galleryProject && <ProjectGallery projectId={galleryProject} onClose={() => setGalleryProject('')} />}
    {deleteTarget && <DeleteProjectDialog projects={deleteTarget.projects} trigger={deleteTarget.trigger}
      onClose={deleted => {
        setDeleteTarget(null);
        if (deleted) setSelectedIds(null);
      }} onDelete={onDelete} />}
  </SidebarInset>;
}

export function RecentProjectCards({ recent, onOpen, onDelete, onAll }: {
  recent: ProjectSummary[];
  onOpen: ProjectListProps['onOpen'];
  onDelete: ProjectListProps['onDelete'];
  onAll(): void;
}) {
  const { t, language } = useLanguage();
  const [gallery, setGallery] = useState('');
  const [target, setTarget] = useState<DeleteTarget | null>(null);
  const grid = useRef<HTMLUListElement>(null);
  const [columns, setColumns] = useState(3);
  useLayoutEffect(() => {
    const element = grid.current!;
    function measure() {
      // The shared auto-fill grid includes empty columns, even with fewer projects.
      setColumns(getComputedStyle(element).gridTemplateColumns.split(' ').length);
    }
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const items = useMemo(() => homeRecentProjects(recent, columns), [recent, columns]);
  const timestamps = useMemo(() => items.map(project => project.updatedAt), [items]);
  const now = useCardClock(timestamps);
  return <section className="grid gap-4">
    <div className="flex flex-wrap items-center gap-2">
      <h2 className="font-heading text-lg font-semibold">{t('navigation.recentProjects')}</h2>
      <Button variant="link" size="sm" onClick={onAll}>{t('start.all')}<ChevronRight /></Button>
    </div>
    <ul ref={grid} className="workspace-card-grid">
      {items.map(project => <ProjectCard key={project.projectId} project={project}
        name={projectDisplayName(project, t)} updatedLabel={projectUpdateLabel(project.updatedAt, now, language, t)}
        onOpen={onOpen} onGallery={setGallery} onRequestDelete={setTarget} />)}
    </ul>
    {gallery && <ProjectGallery projectId={gallery} onClose={() => setGallery('')} />}
    {target && <DeleteProjectDialog projects={target.projects} trigger={target.trigger}
      onClose={() => setTarget(null)} onDelete={onDelete} />}
  </section>;
}
