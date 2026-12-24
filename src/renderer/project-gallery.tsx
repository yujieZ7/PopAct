import { Component, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Download, FolderOpen, Image, Info, LoaderCircle, Play, Trash2 } from 'lucide-react';
import { galleryFrameResolution, type GalleryItem } from '../shared/frame-render';
import type { GalleryVideo } from '../shared/video-export';
import { FrameThumbnail, GalleryFrameViewer, GalleryMediaViewer } from './gallery-media-viewer';
import { Badge } from './components/ui/badge';
import { Button } from './components/ui/button';
import { Dialog, DialogContent, DialogIconClose, DialogTitle } from './components/ui/dialog';
import { Empty } from './components/ui/empty';
import { Spinner } from './components/ui/spinner';
import { WindowToast } from './components/ui/toast';
import { useLanguage } from './language';
import { ViewportTooltip } from './viewport-controls/viewport-tooltip';
import { cardTimeLabel, cardTimeRefreshDelay } from './card-time';
import { GalleryArrivalOverlay, useGalleryArrivals } from './gallery-arrival';

const labels = {
  preparing: 'render.preparing', uploading: 'render.uploading', importing: 'render.importing',
  submitting: 'gallery.rendering', rendering: 'gallery.rendering', saving: 'gallery.rendering',
  ready: 'render.saved', failed: 'gallery.failed', unknown: 'gallery.failed',
  pollPaused: 'gallery.failed', savePending: 'gallery.failed'
} as const;

interface GalleryProps {
  projectId: string;
  exportingVideo?: boolean;
  onClose?(): void;
  openVideoId?: string;
  onVideoOpened?(): void;
}

type Entry = GalleryItem | GalleryVideo;
const frame = (item: Entry): item is GalleryItem => 'cameraName' in item;
function created(item: Entry) { return item.createdAt ?? ('completedAt' in item ? item.completedAt ?? 0 : 0); }

function galleryVideoSource(item: Entry, projectId: string, thumbnail = false) {
  if (frame(item)) return undefined;
  const url = 'studio-video://gallery/' + item.id + '?project=' + encodeURIComponent(projectId);
  return thumbnail ? url + '#t=0.001' : url;
}

function isRendering({ state }: Pick<GalleryItem, 'state'>) {
  return state === 'preparing' || state === 'uploading' || state === 'importing' || state === 'submitting' || state === 'rendering' || state === 'saving';
}

function Gallery({ projectId, exportingVideo, onClose, openVideoId, onVideoOpened, initiallyOpen }: GalleryProps & { initiallyOpen: boolean }) {
  const { t, language } = useLanguage();
  const [openedAt] = useState(Date.now);
  const previousStates = useRef(new Map<string, string>());
  const [failureNotice, setFailureNotice] = useState(0);
  const galleryTitle = useRef<HTMLHeadingElement>(null);
  const [open, setOpen] = useState(initiallyOpen || !!onClose);
  const [items, setItems] = useState<GalleryItem[]>([]);
  const [videos, setVideos] = useState<GalleryVideo[]>();
  const [videoLoadFailed, setVideoLoadFailed] = useState(false);
  const videoListVersion = useRef(0);
  const [clock, setClock] = useState(Date.now);
  const [deleteTarget, setDeleteTarget] = useState<Entry>();
  const [deleting, setDeleting] = useState(false);
  const [framesLoaded, setFramesLoaded] = useState(false);
  const [selected, setSelected] = useState('');
  const [framesBusy, setFramesBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [videoError, setVideoError] = useState<'gallery.saveFailed' | 'video.revealFailed' | 'gallery.deleteFailed'>();
  const arrivals = useGalleryArrivals(projectId, open);
  const presentFrames = useRef(arrivals.present);
  presentFrames.current = arrivals.present;
  useEffect(() => {
    if (!open) return;
    setVideoLoadFailed(false);
    let active = true;
    async function refresh() {
      const current = ++videoListVersion.current;
      try {
        const result = await window.studio.listGalleryVideos(projectId);
        if (active && current === videoListVersion.current) {
          setVideos(result);
          setVideoLoadFailed(false);
        }
      } catch {
        if (active && current === videoListVersion.current) setVideoLoadFailed(true);
      }
    }
    const off = window.studio.onVideoExport(job => {
      if (job.projectId === projectId && job.state === 'completed') void refresh();
    });
    void refresh();
    return () => { active = false; off(); };
  }, [projectId, open]);
  useEffect(() => {
    let active = true, version = 0;
    let previous: Map<string, GalleryItem['state']> | undefined;
    const refresh = async () => {
      const current = ++version;
      try {
        const next = await window.studio.listFrames(projectId);
        if (!active || current !== version) return;
        const fresh = previous ? next.filter(item => item.state === 'ready' && previous?.get(item.id) !== 'ready') : [];
        previous = new Map(next.map(item => [item.id, item.state]));
        setFramesBusy(next.some(isRendering));
        setFramesLoaded(true); setItems(next); setFailed(false);
        if (fresh.length) {
          void Promise.all(fresh.map(async item => {
            const aspect = item.width / Math.max(1, item.height);
            try {
              const src = await window.studio.readFrameImage(item.id, true, projectId);
              return { id: item.id, src, aspect, media: 'image' as const };
            } catch {
              return { id: item.id, src: '', aspect, media: 'image' as const };
            }
          })).then(cards => { if (active) presentFrames.current(cards); });
        }
      } catch { if (active && current === version) setFailed(true); }
    };
    const off = window.studio.onFramesChanged(refresh);
    void refresh();
    return () => { active = false; off(); };
  }, [projectId]);
  const entries = useMemo(() => [...items, ...(videos ?? [])].sort((a, b) => created(b) - created(a)),
    [items, videos]);
  const now = new Date(clock);
  useEffect(() => {
    const next = new Map<string, string>();
    let newlyFailed = false;
    for (const item of items) {
      const id = item.id;
      const previous = previousStates.current.get(id);
      next.set(id, item.state);
      if (item.state !== 'failed' || previous === 'failed') continue;
      const failedAt = item.failedAt;
      if (previous !== undefined || (failedAt ?? item.createdAt) >= openedAt) newlyFailed = true;
    }
    previousStates.current = next;
    if (!open && newlyFailed) setFailureNotice(count => count + 1);
  }, [items, open, openedAt]);
  useEffect(() => {
    if (!failureNotice) return;
    if (open) {
      setFailureNotice(0);
      return;
    }
    const timer = window.setTimeout(() => setFailureNotice(0), 4000);
    return () => window.clearTimeout(timer);
  }, [open, failureNotice]);
  const available = (item: Entry) => !frame(item) || item.state === 'ready';
  const current = entries.find(item => item.id === selected && available(item));
  const loadFailed = failed || videoLoadFailed;
  const galleryLoaded = framesLoaded && videos !== undefined && !loadFailed;
  const allFailed = !entries.length && failed && videoLoadFailed;
  useEffect(() => {
    if (!open) return;
    let timer: number | undefined;
    const timestamps = entries.map(created);
    function refreshClock() {
      window.clearTimeout(timer);
      const now = new Date();
      const nowMs = now.getTime();
      setClock(nowMs);
      timer = window.setTimeout(refreshClock, cardTimeRefreshDelay(timestamps, now));
    }
    refreshClock();
    document.addEventListener('visibilitychange', refreshClock);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', refreshClock);
    };
  }, [open, entries]);
  const videoOpened = useRef(onVideoOpened);
  videoOpened.current = onVideoOpened;
  useEffect(() => {
    if (!openVideoId) return;
    setSelected(openVideoId);
    setVideoError(undefined);
    setClock(Date.now());
    setOpen(true);
    videoOpened.current?.();
  }, [openVideoId]);
  function select(id: string) { setSelected(id); setVideoError(undefined); }
  function openGallery() {
    select('');
    setClock(Date.now());
    setOpen(true);
  }
  function closePreview() { select(''); }
  async function save(item: Entry) {
    if (!available(item)) { setClock(Date.now()); return; }
    try {
      if (frame(item)) await window.studio.saveFrameImage(item.id, projectId);
      else await window.studio.saveGalleryVideo(item.id, projectId);
    } catch { setVideoError('gallery.saveFailed'); }
  }
  async function remove() {
    if (!deleteTarget || deleting) return;
    setDeleting(true);
    try {
      await window.studio.deleteGalleryItem(projectId, frame(deleteTarget) ? 'frame' : 'video', deleteTarget.id);
      if (frame(deleteTarget)) setItems(previous => previous.filter(item => item.id !== deleteTarget.id));
      else {
        const version = ++videoListVersion.current;
        setVideos(previous => previous?.filter(item => item.id !== deleteTarget.id));
        try {
          const updated = await window.studio.listGalleryVideos(projectId);
          if (version === videoListVersion.current) setVideos(updated);
        } catch { if (version === videoListVersion.current) setVideoLoadFailed(true); }
      }
      setVideoError(undefined);
    } catch { setVideoError('gallery.deleteFailed'); }
    finally { setDeleting(false); setDeleteTarget(undefined); }
  }
  const actionClass = 'pointer-events-none rounded-full bg-background p-1.5 text-foreground opacity-0 shadow hover:bg-muted ' +
    'group-hover:pointer-events-auto group-hover:opacity-100 focus-visible:opacity-100';
  const rendering = framesBusy || exportingVideo;
  const galleryLabel = arrivals.unseen > 0 ? t('gallery.newItems', { count: arrivals.unseen }) : t('render.gallery');
  const selectedVideoSrc = current && galleryVideoSource(current, projectId);
  const videoResolution = ({ resolution }: Pick<GalleryVideo, 'resolution'>) => resolution ? t('gallery.videoResolution', { resolution }) : '';
  return <>
    {!open && failureNotice > 0 && <WindowToast role="alert" className="bg-background text-destructive"
      onClose={() => setFailureNotice(0)}>{t('gallery.failed')}</WindowToast>}
    {!onClose && <span ref={arrivals.anchor} className="relative inline-flex">
      <ViewportTooltip label={galleryLabel} delayMs={0}>
        <Button size="icon-sm" variant="ghost" className="relative" aria-label={t('render.gallery')}
          aria-description={arrivals.unseen > 0 ? galleryLabel : rendering ? t('gallery.rendering') : undefined}
          aria-haspopup="dialog" aria-expanded={open} onClick={openGallery}>
          <Image />
          {rendering && <span aria-hidden="true" className="pointer-events-none absolute right-0 bottom-0 grid size-3.5 place-items-center">
            <LoaderCircle className="size-3.5 rounded-full bg-background motion-safe:animate-spin" />
          </span>}
          {arrivals.unseen > 0 && <span aria-hidden="true"
            className="absolute -top-0.5 -right-0.5 grid min-w-4 place-items-center rounded-full bg-primary px-1 text-[10px] leading-4 text-primary-foreground tabular-nums">
            {arrivals.unseen > 9 ? '9+' : arrivals.unseen}
          </span>}
        </Button>
      </ViewportTooltip>
      {arrivals.unseen > 0 && <span className="sr-only" role="status">{galleryLabel}</span>}
    </span>}
    {arrivals.flight && <GalleryArrivalOverlay card={arrivals.flight.card} target={arrivals.flight.target} onDone={arrivals.finishFlight} />}
    <Dialog open={open} onOpenChange={next => {
      setOpen(next);
      if (!next) { setVideos(undefined); onClose?.(); }
    }}>
      <DialogContent initialFocus={galleryTitle} showCloseButton={false}
        className="flex h-[min(36rem,92dvh)] flex-col gap-4 rounded-3xl bg-zinc-50 p-5 shadow-none ring-0 sm:max-w-[min(48rem,calc(100%-2rem))] dark:bg-popover">
        <DialogTitle ref={galleryTitle} tabIndex={-1} className="text-lg leading-6 font-semibold outline-none">{t('render.gallery')}</DialogTitle>
        {loadFailed && <p role="alert">{t(allFailed ? 'render.galleryLoadFailed' : 'gallery.partialLoadFailed')}</p>}
        {videoError && <p role="alert">{t(videoError)}</p>}
        <div className="min-h-0 flex-1 overflow-y-auto [scrollbar-width:none]">
          {!entries.length && galleryLoaded && !videoError &&
            <Empty title={t('render.emptyGallery')}
              className="mx-auto mt-0 min-h-full w-fit max-w-full content-center border-0 bg-transparent py-0" />}
          <div className="grid grid-cols-2 gap-x-2.5 gap-y-2.5 min-[480px]:grid-cols-3 sm:grid-cols-5">
            {entries.map(item => {
              const playable = available(item);
              const statusLabel = frame(item) && item.state === 'submitting' ? 'render.submitting'
                : frame(item) && item.state === 'saving' ? 'render.saving'
                : 'state' in item ? labels[item.state] : 'render.saved';
              const canDelete = playable || ('state' in item && item.state === 'failed');
              const badgeLabel = frame(item) ? 'gallery.localImage' : item.verification ? 'gallery.localReview' : 'gallery.localVideo';
              const timestamp = created(item);
              const stamp = cardTimeLabel(timestamp, now, language, t, { minutesAgo: 'gallery.minutesAgo' });
              const mediaSpecs = frame(item) ? galleryFrameResolution(item) : videoResolution(item);
              const sourceLabel = badgeLabel && t(badgeLabel);
              const isOriginalImage = badgeLabel === 'gallery.localImage';
              const sourceVariant = isOriginalImage ? 'secondary' : 'default';
              const sourceBadgeClass = isOriginalImage ? 'max-w-14' : 'bg-black/60 px-1.5 text-[10px] text-white';
              const badges = <span className="pointer-events-none absolute inset-x-1.5 top-1.5 flex items-center gap-0.5">
                {sourceLabel && <Badge variant={sourceVariant} title={sourceLabel}
                  className={'pointer-events-auto ' + (badgeLabel === 'gallery.localReview' ? 'shrink-0 ' : 'min-w-0 shrink ') + sourceBadgeClass}>
                  <span className="truncate">{sourceLabel}</span>
                </Badge>}
                {mediaSpecs && <Badge variant={isOriginalImage ? 'secondary' : 'default'} title={mediaSpecs}
                  className={'pointer-events-auto min-w-0 shrink ' +
                    (isOriginalImage ? '' : 'max-w-[80px] bg-black/60 px-1.5 text-[10px] tabular-nums text-white')}>
                  <span className="truncate">{mediaSpecs}</span>
                </Badge>}
              </span>;
              return <article key={item.id} className="group min-w-0">
                <div className="relative grid aspect-square place-content-stretch overflow-hidden rounded-xl bg-zinc-200 dark:bg-muted">
                  {playable ? <button aria-label={frame(item) ? item.cameraName : stamp}
                    className="relative grid size-full place-items-center overflow-hidden"
                    onClick={() => select(item.id)}>
                    {frame(item) ? <FrameThumbnail item={item} /> : <>
                      <video preload="metadata" muted aria-hidden="true" className="absolute size-full object-cover"
                        src={galleryVideoSource(item, projectId, true)} />
                      <Play aria-hidden="true" className="relative size-7 rounded-full bg-black/45 fill-white p-1.5 text-white" />
                    </>}
                    {playable && badges}
                  </button> : <div className="flex flex-col items-center justify-center gap-1 text-center text-sm" role="status">
                    {'state' in item && item.state === 'failed' ? <>
                      <span className="inline-flex items-center gap-1">
                        <span role="alert" className="text-destructive">{t(labels.failed)}</span>
                      </span>
                    </> : statusLabel === 'gallery.rendering' ? <>
                      <LoaderCircle aria-hidden="true" className="size-5 motion-safe:animate-spin" />
                      <span className="inline-flex items-center gap-1">{t('gallery.rendering')}
                        <ViewportTooltip label={t('gallery.wait')} delayMs={0}>
                          <button type="button" aria-label={t('gallery.wait')}><Info className="size-3" /></button>
                        </ViewportTooltip>
                      </span>
                    </> :
                      (frame(item)) && <>
                        <span className="inline-flex items-center gap-1">
                          {t(statusLabel)}
                          {statusLabel === 'render.uploading' &&
                            <Spinner aria-hidden="true" className="size-3.5 shrink-0 motion-reduce:animate-none" />}
                        </span>
                        {frame(item) && (item.state === 'uploading' || item.state === 'importing') && item.uploadProgress &&
                          <span className="tabular-nums text-muted-foreground">{t('render.uploadProgress', item.uploadProgress)}</span>}
                      </>}
                  </div>}
                  {!playable && badges}
                  {canDelete && <div className="pointer-events-none absolute inset-x-1 bottom-1.5 flex flex-wrap items-center justify-end gap-0.5">
                    {playable && !frame(item) &&
                      <ViewportTooltip label={t('video.reveal')}>
                        <button type="button" aria-label={t('video.reveal')} className={actionClass}
                          onClick={() => window.studio.revealVideoExport(item.id, projectId).catch(() => setVideoError('video.revealFailed'))}>
                          <FolderOpen aria-hidden="true" className="size-4" />
                        </button>
                      </ViewportTooltip>}
                    {playable && <button type="button" aria-label={t('gallery.download')} className={actionClass}
                      onClick={() => void save(item)}><Download className="size-4"/></button>}
                    <button type="button" aria-label={t('assets.delete')} className={actionClass}
                      onClick={() => setDeleteTarget(item)}><Trash2 className="size-4"/></button>
                  </div>}
                </div>
                <time dateTime={new Date(timestamp).toISOString()} className="mt-1.5 block text-xs tabular-nums text-muted-foreground">{stamp}</time>
              </article>;
            })}
          </div>
        </div>
        <Dialog open={!!current} onOpenChange={next => { if (!next) closePreview(); }}>
          {current && (frame(current) ? <GalleryFrameViewer key={current.id} item={current} onClose={closePreview} /> :
            selectedVideoSrc && <GalleryMediaViewer key={selectedVideoSrc} kind="video" src={selectedVideoSrc} title={t('gallery.videoPreview')} onClose={closePreview} />)}
        </Dialog>
        <Dialog open={!!deleteTarget} onOpenChange={next => { if (!next && !deleting) setDeleteTarget(undefined); }}>
          <DialogContent showCloseButton={false}><DialogTitle>{t('gallery.confirmDelete')}</DialogTitle>
            <div className="flex justify-end gap-2"><Button variant="outline" disabled={deleting} onClick={() => setDeleteTarget(undefined)}>{t('common.cancel')}</Button>
              <Button variant="destructive" disabled={deleting} onClick={() => void remove()}>{t('assets.delete')}</Button></div>
          </DialogContent>
        </Dialog>
        <DialogIconClose />
      </DialogContent>
    </Dialog>
  </>;
}

export function ProjectGallery(props: GalleryProps) {
  const key = props.projectId;
  return <GalleryErrorBoundary key={key} fallback={retry => <GalleryRecovery retry={retry} onClose={props.onClose} />}>
    {retrying => <Gallery {...props} initiallyOpen={retrying} />}
  </GalleryErrorBoundary>;
}

class GalleryErrorBoundary extends Component<{
  children(retrying: boolean): ReactNode;
  fallback(retry: () => void): ReactNode;
}> {
  state = { failed: false, retrying: false };

  static getDerivedStateFromError() { return { failed: true }; }

  componentDidCatch(error: Error) { console.error('[Gallery] Failed to render', error); }

  render() {
    return this.state.failed ? this.props.fallback(() => this.setState({ failed: false, retrying: true }))
      : this.props.children(this.state.retrying);
  }
}

function GalleryRecovery({ retry, onClose }: { retry(): void; onClose?: () => void }) {
  const { t } = useLanguage();
  if (!onClose) return <ViewportTooltip label={t('render.galleryLoadFailed')}>
    <Button size="icon-sm" variant="ghost" aria-label={t('common.retry')} onClick={retry}><Image /></Button>
  </ViewportTooltip>;
  return <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
    <DialogContent showCloseButton={false}>
      <DialogTitle>{t('render.gallery')}</DialogTitle>
      <p role="alert">{t('render.galleryLoadFailed')}</p>
      <div className="flex justify-end gap-2">
        <Button variant="outline" onClick={onClose}>{t('common.close')}</Button>
        <Button onClick={retry}>{t('common.retry')}</Button>
      </div>
    </DialogContent>
  </Dialog>;
}
