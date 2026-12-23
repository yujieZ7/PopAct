import { useEffect, useRef, useState, type RefObject } from 'react';
import { Menu } from '@base-ui/react/menu';
import { FileOutput, LoaderCircle } from 'lucide-react';
import type { BlenderExportState, SceneGlbExportRequest, StudioProject } from '../shared/project';
import { Button } from './components/ui/button';
import { WindowToast } from './components/ui/toast';
import { cn } from './lib/utils';
import { useLanguage } from './language';
import { ViewportTooltip } from './viewport-controls/viewport-tooltip';
import { dismissProRenderPromo, isProRenderPromoDismissed } from './pro-render-promo';
import { ProRenderPromoCard } from './pro-render-promo-card';

const itemClass = 'cursor-pointer rounded-lg px-3 py-2 text-sm outline-none data-highlighted:bg-muted data-disabled:cursor-default data-disabled:opacity-50';
type Format = 'glb' | 'project' | 'blender';
const failures = { glb: 'scene.exportGlbFailed', project: 'export.projectFailed',
  blender: 'export.blenderFailed', version: 'export.blenderVersion',
  proDownload: 'export.proDownloadFailed' } as const;

export function ProjectExportMenu({ trigger, project, selectedModelId, videoDisabled, beginVideo }: {
  trigger: RefObject<HTMLButtonElement | null>; project: Pick<StudioProject, 'projectId' | 'revision'>;
  selectedModelId?: string;
  videoDisabled: boolean; beginVideo(): void;
}) {
  const { t } = useLanguage();
  const openingVideo = useRef(false);
  const [saving, setSaving] = useState<Format>();
  const [receipt, setReceipt] = useState<{ path: string } | { failed: keyof typeof failures }>();
  const [blender, setBlender] = useState<BlenderExportState>();
  const [promoVisible, setPromoVisible] = useState(() => !isProRenderPromoDismissed());
  const projectId = project.projectId;
  useEffect(() => {
    let version = 0;
    const refresh = () => {
      const current = ++version;
      void window.studio.getBlenderExportState(projectId).then(state => {
        if (current === version) setBlender(state);
      }).catch(() => { if (current === version) setBlender({}); });
    };
    const unsubscribe = window.studio.onBlenderExportChanged(refresh);
    refresh();
    return () => { version++; unsubscribe(); };
  }, [projectId]);
  const receiptId = blender?.receipt?.jobId;
  useEffect(() => {
    if (!receiptId) return;
    const timer = window.setTimeout(() => { void window.studio.dismissBlenderExportReceipt(projectId, receiptId); }, 4000);
    return () => window.clearTimeout(timer);
  }, [projectId, receiptId]);
  const ownedJob = blender?.active?.projectId === projectId ? blender.active : undefined;
  const busy = !!saving || !!ownedJob;
  const feedback = blender?.receipt ?? receipt;
  useEffect(() => {
    if (!receipt) return;
    const timer = window.setTimeout(() => setReceipt(undefined), 4000);
    return () => window.clearTimeout(timer);
  }, [receipt]);

  async function download(format: Format, glbOptions?: Omit<SceneGlbExportRequest, 'projectId' | 'revision'>) {
    setSaving(format);
    setReceipt(undefined);
    try {
      const request = { projectId: project.projectId, revision: project.revision };
      const writers = { project: window.studio.exportProjectFile, blender: window.studio.exportBlenderProject };
      const path = format === 'glb' ? await window.studio.exportSceneGlb({ ...request, ...glbOptions })
        : await writers[format](request);
      if (format !== 'blender' && path) setReceipt({ path });
    } catch (error) {
      // Blender receipts are owned by the main process and survive project switches.
      if (format !== 'blender') setReceipt({ failed: format });
      else {
        const state = await window.studio.getBlenderExportState(projectId).catch(() => undefined);
        if (!state?.active && !state?.receipt)
          setReceipt({ failed: String(error).includes('BLENDER_VERSION_UNSUPPORTED') ? 'version' : format });
      }
    } finally {
      setSaving(undefined);
    }
  }

  function openVideoSettings() {
    openingVideo.current = true;
    beginVideo();
  }

  function closePromo() {
    dismissProRenderPromo();
    setPromoVisible(false);
  }

  async function downloadPro() {
    try {
      await window.studio.openProDownload();
    } catch {
      setReceipt({ failed: 'proDownload' });
    }
  }

  function closeFeedback() {
    if (!receiptId) {
      setReceipt(undefined);
      return;
    }
    setBlender(current => current?.receipt?.jobId === receiptId ? { ...current, receipt: undefined } : current);
    void window.studio.dismissBlenderExportReceipt(projectId, receiptId).catch(() => undefined);
  }

  return <>
    <Menu.Root onOpenChange={open => { if (open) openingVideo.current = false; }}>
      <ViewportTooltip label={t('export.menu')} delayMs={0}>
        <Menu.Trigger ref={trigger} render={<Button size="icon-sm" variant="ghost" />}
          aria-label={t('export.menu')}>{ownedJob ? <LoaderCircle className="animate-spin" /> : <FileOutput />}</Menu.Trigger>
      </ViewportTooltip>
      <Menu.Portal>
        <Menu.Positioner align="end" sideOffset={6} className="z-50">
          <Menu.Popup aria-label={t('export.menu')} finalFocus={() => !openingVideo.current}
            className={cn('min-w-40 rounded-2xl border border-border bg-popover p-1 text-popover-foreground shadow-lg outline-none',
              promoVisible && 'min-w-[19.5rem]')}>
            <Menu.Item className={itemClass} disabled={videoDisabled} onClick={openVideoSettings}>
              {t('video.export')}
            </Menu.Item>
            {promoVisible && <ProRenderPromoCard onClose={closePromo} onDownload={() => { void downloadPro(); }} />}
            <Menu.Separator className="my-1 border-t border-border" />
            <Menu.Item className={itemClass} disabled={busy} onClick={() => download('project')}>{t('export.projectFile')}</Menu.Item>
            <Menu.Item className={itemClass} disabled={!blender || (!ownedJob && (!!saving || !!blender.active))} onClick={() =>
              ownedJob ? window.studio.cancelBlenderExport(ownedJob.jobId) : download('blender')}>
              {t(ownedJob ? 'export.cancelBlender' : 'export.blender')}
            </Menu.Item>
            <Menu.Item className={itemClass} disabled={busy} onClick={() => download('glb')}>{t('scene.exportGlb')}</Menu.Item>
            <Menu.Item className={itemClass} disabled={busy} onClick={() => download('glb', { includeGround: false })}>
              {t('scene.exportGlbWithoutGround')}
            </Menu.Item>
            <Menu.Item className={itemClass} disabled={busy || !selectedModelId}
              onClick={() => { if (selectedModelId) void download('glb', { objectId: selectedModelId }); }}>
              {t('scene.exportSelectedGlb')}
            </Menu.Item>
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
    {feedback && <WindowToast role={'path' in feedback ? 'status' : 'alert'} onClose={closeFeedback}>
      {'path' in feedback ? t('scene.savedTo', { path: feedback.path })
        : t(failures[feedback.failed])}
    </WindowToast>}
  </>;
}
