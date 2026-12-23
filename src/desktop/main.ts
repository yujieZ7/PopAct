import { FrameRenders, localFrameRegion } from './frame-render';
import type { FrameInput } from '../shared/frame-render';
import { convertAsset } from './asset-conversion';
import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, net, protocol, shell, type IpcMainInvokeEvent } from 'electron';
import { CodexConfiguration, CodexLauncher, prepareCodexChat, resolveCodexDraftUrl } from './codex-launch';
import { desktopAgentLaunchUrl, launchDesktopAgent } from './desktop-agent-launch';
import { codexDesktop } from './codex-desktop';
import { isCodexThreadArchived, withCodexServer } from './codex-thread';
import { registeredAgent, configureClaudeConnection, configureSceneApprovals, configureWorkBuddyMcp, desktopAgentConfigDir } from './desktop-agent-settings';
import { UpdateRegistry } from './update-registry';
import { ClientUpdater, clientRelease } from './client-updater';
import { replaceMacApp, launchWindowsInstaller } from './install-client';
import { randomUUID } from 'node:crypto';
import type { SkillCopy, SkillDocument } from '../shared/skills';
import { SkillRegistry } from '../runtime/skills';
import { copyFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { AgentConnections } from '../runtime/agent-connections';
import { startStudioServer } from '../runtime/server';
import { prepareRetest, type RetestRequest } from '../runtime/retest';
import { publishDesktopSession, sessionFile } from '../runtime/session';
import { ProjectCoverStore } from './project-cover-store';
import { PageNavigation } from './page-navigation';
import type { PageRequest } from '../shared/navigation';
import { readWindowState, rememberWindowState } from './window-state';
import { quickStartDraftSchema, type QuickStartDraft } from '../shared/quick-start-draft';
import { z } from 'zod';
import { MediaGeneration } from './media-generation';
import { GenerationProfiles } from './generation-profiles';
import { listFalModelInputs } from './native-model-catalog';
import { importIntoProject } from './project-import';
import { installExampleProjects } from './example-projects';
import { DesktopModelLibrary } from './model-library';
import { ModelGenerationService, openGenerationRoutes } from './model-generation';
import { CustomModelGeneration } from './custom-model-generation';
import { providerIds } from './custom-model-provider';
import { generationProviders } from '../shared/generation-profiles';
import { launchDetails } from '../runtime/window-activation';
import { VideoExportDiagnostics } from './video-export-diagnostics';
import { openVideoSnapshot } from './video-snapshot-viewport';
import { planStill } from '../runtime/video-frame-plan';
import { withinRenderDeadline } from './render-deadline';
import { TimelineVideoExporter } from './timeline-video';
import { VideoGallery } from './video-gallery';
import { availableVideoPath, videoFilename } from './video-filename';
import { exportSceneGlb, readModelAsset } from '../runtime/glb-export';
import { exportGlb, exportModelAsset, exportTimeline, exportViewport } from '../runtime/edit';
import { BlenderExport } from '../exports/blender/exporter';
import { findBlender } from '../exports/blender/installation';
import { EditorInspector } from './editor-inspector';
import { desktopWorkbenchActions } from './workbench-actions';
import { ViewportExporter } from './viewport-export';
import type { ProjectImportRequest, ProjectMenuAction, ProjectMenuOptions, ProjectTemplate, ViewportCapture, ViewportSnapshot } from '../shared/project';
import { broadcastScene } from './scene-broadcast';
import { StudioError, Workspace } from '../runtime/workspace';

const profile = process.env.STUDIO_USER_DATA ? resolve(process.env.STUDIO_USER_DATA) : undefined;
if (profile) app.setPath('userData', profile);
protocol.registerSchemesAsPrivileged([{ scheme: 'studio-video', privileges: { standard: true, secure: true, stream: true } }]);
const instance = { launch: launchDetails() };
let window: BrowserWindow | undefined;
async function launch() {
  const devUrl = !app.isPackaged && process.env.STUDIO_RENDERER_URL
    ? new URL(process.env.STUDIO_RENDERER_URL) : undefined;
  if (devUrl && (devUrl.protocol !== 'http:' || devUrl.hostname !== '127.0.0.1' || !devUrl.port))
    throw new Error('Invalid renderer development URL.');
  const html = join(__dirname, '../../renderer/index.html');
  const iconName = process.platform === 'darwin' ? 'popact-macos.png' : 'popact-logo.png';
  const icon = app.isPackaged ? join(dirname(html), 'brand', iconName)
    : resolve(__dirname, '../../../src/renderer/assets/brand', iconName);
  if (!app.isPackaged) app.dock?.setIcon(icon);
  const directory = join(app.getPath('userData'), 'projects');
  const requestedFile = process.env.STUDIO_PROJECT_FILE && resolve(process.env.STUDIO_PROJECT_FILE);
  const startup = requestedFile ? await realpath(requestedFile).catch(() => requestedFile) : undefined;
  let video: TimelineVideoExporter | undefined;
  const workspace = new Workspace(directory, startup, (scene, kind, openedTab, background) => {
    video?.sceneChanged(scene);
    if (window && !window.isDestroyed()) broadcastScene(window.webContents, workspace, scene, kind, openedTab, background);
  }, tasks => {
    if (window && !window.isDestroyed()) window.webContents.send('studio:build-tasks', tasks);
  }, summary => {
    if (window && !window.isDestroyed()) window.webContents.send('studio:project-summary-changed', summary);
  });
  const opensProject = !!startup && process.env.STUDIO_OPEN_PROJECT === '1';
  await installExampleProjects(directory, app.getLocale());
  await workspace.init(opensProject);
  const release = clientRelease(app.isPackaged, require('./release.json'));
  const windowStateFile = join(app.getPath('userData'), 'window-state.json');
  const savedWindow = await readWindowState(windowStateFile);
  window = new BrowserWindow({
    title: 'PopAct', ...(savedWindow?.bounds ?? { width: 1120, height: 740 }),
    minWidth: 640, minHeight: 420, show: false,
    ...(process.platform === 'darwin' && { titleBarStyle: 'hidden', trafficLightPosition: { x: 7, y: 13 } }),
    ...(process.platform === 'win32' && {
      titleBarStyle: 'hidden', titleBarOverlay: { height: 40, color: '#e4e4e7', symbolColor: '#27272a' }
    }),
    backgroundColor: '#edf0f0', icon,
    webPreferences: {
      additionalArguments: ['--studio-release=' + release.version, '--studio-release-source=' + release.source,
        ...(opensProject ? ['--studio-open-project'] : process.argv.includes('--studio-home') ? ['--studio-home'] : [])],
      preload: join(__dirname, 'preload.js'), sandbox: true, contextIsolation: true, nodeIntegration: false }
  });
  if (process.platform === 'win32') window.removeMenu();
  if (savedWindow?.maximized) window.maximize();
  if (savedWindow?.fullScreen) window.setFullScreen(true);
  window.show();
  rememberWindowState(window, windowStateFile);
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', event => event.preventDefault());
  function trustedFrame({ senderFrame }: Pick<IpcMainInvokeEvent, 'senderFrame'>) {
    return senderFrame && senderFrame === window?.webContents.mainFrame &&
      (devUrl ? new URL(senderFrame.url).origin === devUrl.origin : senderFrame.url === pathToFileURL(html).href);
  }
  function handle<Args extends unknown[]>(channel: string, action: (...args: Args) => unknown) {
    ipcMain.handle('studio:' + channel, (event: IpcMainInvokeEvent, ...args: Args) => {
      if (!trustedFrame(event)) throw new Error('Unknown frame');
      return action(...args);
    });
  }
  const codexUrl = 'codex://threads/new';
  const desktop = codexDesktop(async () => {
    let info;
    try {
      info = await app.getApplicationInfoForProtocol(codexUrl);
    } catch (error) {
      if (app.getApplicationNameForProtocol(codexUrl)) throw error;
      return undefined;
    }
    if (info.path) return info.path;
    if (info.name) throw new Error('The registered Codex application has no executable path.');
    return undefined;
  }, url => shell.openExternal(url));
  const configuration = new CodexConfiguration(join(app.getAppPath(), 'dist/node/mcp/main.js'), process.execPath, profile);
  handle('mcp-connection', () => configuration.connection);
  const codex = new CodexLauncher(prepareCodexChat(configuration, join(app.getPath('userData'), 'codex-workspace'),
    desktop.cli), desktop.open);
  const isArchived = async (id: string) => {
    const cli = await desktop.cli();
    return !!cli && isCodexThreadArchived(cli, id);
  };
  const agents = new AgentConnections();
  handle('agent-connections', () => agents.list());
  handle('home-agent-setup', async () => {
    const home = app.getPath('home');
    async function inspectCodex() {
      const cli = await desktop.cli();
      if (!cli) return 'unavailable';
      return await withCodexServer(cli, call => configuration.registered(call)) ? 'configured' : 'missing';
    }
    async function inspect(agent: 'Claude Code' | 'WorkBuddy') {
      return await registeredAgent(agent, home, configuration.connection) ? 'configured' : 'missing';
    }
    const [codexStatus, claude, workBuddy] = await Promise.all([
      inspectCodex().catch(() => 'unknown'),
      inspect('Claude Code').catch(() => 'unknown'),
      inspect('WorkBuddy').catch(() => 'unknown')
    ]);
    return { Codex: codexStatus, 'Claude Code': claude, WorkBuddy: workBuddy };
  });
  async function openDesktopAgent(agent: unknown, entry?: unknown, workflowPrompt?: string | QuickStartDraft) {
    if (agent !== 'Claude Code' && agent !== 'WorkBuddy') throw new Error('Unknown desktop agent');
    agents.connecting(agent);
    try {
      const url = desktopAgentLaunchUrl(agent, entry === 'home' ? configuration.connection : undefined, workflowPrompt);
      const configDir = desktopAgentConfigDir(agent, app.getPath('home'));
      try {
        if (agent === 'WorkBuddy') await configureWorkBuddyMcp(configDir, configuration.connection);
        else await configureClaudeConnection(app.getPath('home'), configuration.connection);
      } catch (error) {
        console.warn('[' + agent + '] Could not register PopAct MCP', (error as NodeJS.ErrnoException).code ?? 'invalid_settings');
        agents.failed(agent);
        return 'configFailed' as const;
      }
      try {
        await configureSceneApprovals(agent, configDir, app.getPath('userData'));
      } catch (error) {
        console.warn('[' + agent + '] Could not configure scene tool approvals', (error as NodeJS.ErrnoException).code ?? 'invalid_settings');
      }
      await launchDesktopAgent(agent, url, link => shell.openExternal(link));
    } catch (error) {
      agents.cancel(agent);
      throw error;
    }
  }
  handle('open-workbuddy-authorization', async () => {
    try {
      await configureWorkBuddyMcp(desktopAgentConfigDir('WorkBuddy', app.getPath('home')), configuration.connection);
    } catch (error) {
      console.warn('[WorkBuddy] Could not register PopAct MCP', (error as NodeJS.ErrnoException).code ?? 'invalid_settings');
      return 'configFailed' as const;
    }
    await launchDesktopAgent('WorkBuddy', 'workbuddy://connectors?keyword=popact', link => shell.openExternal(link));
  });
  const projectAgentPrompt = z.string().min(1);
  handle('open-desktop-agent', (agent: unknown, entry?: unknown, draft?: unknown) =>
    openDesktopAgent(agent, entry, entry === 'home'
      ? quickStartDraftSchema.optional().parse(draft) : projectAgentPrompt.optional().parse(draft)));
  async function dispatchRetest(request: RetestRequest) {
    const task = await prepareRetest(join(app.getPath('userData'), 'retests'), request);
    if (request.agent === 'Codex') {
      const launch = await codex.start(false, task.prompt);
      if (launch.phase !== 'waiting' && launch.phase !== 'connected') {
        throw new StudioError('launch_conflict', 'Codex could not open the retest: ' + launch.phase);
      }
    } else {
      if (await openDesktopAgent(request.agent, 'home', task.prompt) === 'configFailed') {
        throw new StudioError('launch_conflict', 'Could not register PopAct in the ' + request.agent + ' user configuration.');
      }
    }
    return { agent: request.agent, briefSha256: task.briefSha256, decision: task.decision };
  }
  handle('start-codex-chat', async (replace?: boolean, draft?: unknown, verifyOnly?: unknown) => {
    const workflow = quickStartDraftSchema.or(projectAgentPrompt).optional().parse(draft);
    agents.connecting('Codex');
    const prompt = verifyOnly === true
      ? 'Only report whether PopAct is connected. Do not create or modify a project. Reply in my language.' : workflow;
    const launch = await codex.start(replace === true, prompt);
    if (launch.phase === 'error' && launch.reason === 'notInstalled') agents.cancel('Codex');
    else if (launch.phase === 'error' || launch.phase === 'conflict' || launch.phase === 'expired') agents.failed('Codex');
    return launch;
  });
  handle('codex-launch', () => codex.status());
  handle('convert-asset', convertAsset);
  const skills = await SkillRegistry.open(join(app.getPath('userData'), 'skills'), () => {
    if (window && !window.isDestroyed()) window.webContents.send('studio:skills-changed');
  });
  const media = new MediaGeneration(join(app.getPath('userData'), 'media-generation'), {
    image: join(app.getPath('pictures'), 'PopAct'), video: join(app.getPath('videos'), 'PopAct')
  });
  handle('list-media-models', media.listModels.bind(media));
  handle('media-settings', () => media.configuration());
  handle('save-media-configuration', media.saveProfiles.bind(media));
  const generationProfiles = new GenerationProfiles(join(app.getPath('userData'), 'generation-profiles.json'));
  handle('initialize-generation-profiles', generationProfiles.initialize.bind(generationProfiles));
  handle('generation-profiles', () => generationProfiles.settings());
  handle('list-fal-model-inputs', listFalModelInputs);
  handle('list-native-generation-models', generationProfiles.listModels.bind(generationProfiles));
  handle('save-generation-profile', generationProfiles.save.bind(generationProfiles));
  handle('save-generation-profiles', generationProfiles.saveAll.bind(generationProfiles));
  let candidate: { token: string; directory: string; doc: SkillDocument } | undefined;
  handle('list-skills', () => skills.list('installed'));
  handle('read-skill', (name: string, copy?: SkillCopy) => skills.read(name, false, copy));
  handle('choose-skill', async () => {
    candidate = undefined;
    const { canceled, filePaths } = await dialog.showOpenDialog(window!, { properties: ['openDirectory'] });
    if (canceled) return null;
    const directory = await realpath(filePaths[0]);
    const { doc, update } = await skills.preview(directory);
    const token = randomUUID();
    candidate = { token, directory, doc };
    return { token, name: doc.name, description: doc.description, update };
  });
  handle('install-skill', (token: string) => {
    if (!candidate || candidate.token !== token) throw new Error('Select the skill directory again.');
    const { directory, doc } = candidate;
    candidate = undefined;
    return skills.install(directory, doc);
  });
  handle('set-skill-enabled', (name: string, enabled: boolean, copy?: SkillCopy) => skills.setEnabled(name, enabled, copy));
  handle('remove-skill', (name: string) => skills.remove(name));
  const covers = new ProjectCoverStore(join(app.getPath('userData'), 'project-covers'));
  handle('read-project-cover', (id: string) => covers.read(id));
  handle('read-project-camera', (id: string) => covers.readCamera(id));
  // A closing renderer waits for the file commit before Electron can destroy the window.
  ipcMain.on('studio:save-project-cover', async (event, id: string, snapshot: ViewportSnapshot) => {
    try {
      if (!trustedFrame(event)) throw new Error('Unknown frame');
      if (workspace.hasProject(id)) await covers.save(id, snapshot);
      event.returnValue = true;
    } catch (error) {
      console.warn('Could not save project cover', error);
      event.returnValue = false;
    }
  });
  const library = new DesktopModelLibrary(window);
  const modelDirectory = join(app.getPath('userData'), 'model-generation');
  const activeProjectId = async () => (await workspace.active())?.projectId;
  const assetsChanged = () => {
    if (window && !window.isDestroyed()) window.webContents.send('studio:generating-assets-changed');
  };
  const studioWindow = window;
  const adapters = generationProviders.map(profile => {
    const id = providerIds[profile];
    return { id, profile, service: new CustomModelGeneration(join(modelDirectory, id), generationProfiles, library, studioWindow, activeProjectId, profile, assetsChanged) };
  });
  const routes = openGenerationRoutes(modelDirectory);
  const gallery = new VideoGallery(join(app.getPath('userData'), 'video-gallery.json'), join(app.getPath('videos'), 'PopAct'));
  const videoDiagnostics = new VideoExportDiagnostics(entry => {
    const line = '[PopAct] [VideoExport] ' + JSON.stringify(entry);
    if (entry.event === 'failed') console.error(line);
    else if (entry.event === 'cancelled' || entry.event === 'warning') console.warn(line);
    else console.info(line);
    if (!studioWindow.isDestroyed() && !studioWindow.webContents.isDestroyed())
      studioWindow.webContents.send('studio:video-diagnostic', entry);
  });
  const generation = new ModelGenerationService(routes, generationProfiles, library, adapters);
  const region = await localFrameRegion(app.getPath('userData'), app.getLocaleCountryCode());
  const frameDirectory = join(app.getPath('userData'), 'frame-renders', region === 'cn' ? 'production' : 'production-global');
  const frames = new FrameRenders(frameDirectory, () => {
    if (!studioWindow.isDestroyed()) studioWindow.webContents.send('studio:frames-changed');
  }, undefined, region);
  handle('freeze-frame', async (input: FrameInput) => {
    const scene = await workspace.active();
    if (!scene) throw new Error('FRAME_CHANGED');
    return frames.freeze(input, scene);
  });
  handle('store-screenshot', (token: string, png: ArrayBuffer) => frames.storeScreenshot(token, png));
  handle('release-frame', (id: string) => frames.release(id));
  handle('list-frames', (project: string) => frames.list(project));
  handle('read-frame-image', async (id: string, thumb: boolean, projectId?: string) => {
    const image = await frames.image(id, thumb, projectId);
    return 'data:image/' + image.format + ';base64,' + image.bytes.toString('base64');
  });
  handle('save-frame-image', async (id: string, projectId?: string) => {
    const image = await frames.image(id, false, projectId);
    const { canceled, filePath } = await dialog.showSaveDialog(window!, {
      defaultPath: 'render-' + id + '.' + image.format,
      filters: [{ name: image.format.toUpperCase(), extensions: [image.format] }]
    });
    if (!canceled && filePath) await writeFile(filePath, image.bytes);
  });
  handle('list-generating-assets', async () =>
    (await Promise.all(adapters.map(adapter => adapter.service.listGeneratingAssets()))).flat());
  handle('retry-asset-download', async (taskId: string) => { await generation.retryDownload({ taskId }); });
  handle('model-library-result', library.complete.bind(library));
  workspace.setLocalAssetReader(id => library.readAsset(id));
  handle('read-model-asset', (input: unknown) => readModelAsset(workspace, exportModelAsset.parse(input)));
  handle('read-project-resource', (projectId: string, resourceId: string) => workspace.readProjectResource(projectId, resourceId));
  handle('open-github', () => {
    return shell.openExternal('https://github.com/manycore-research/PopAct');
  });
  handle('open-pro-download', () => {
    return shell.openExternal('https://www.luxreal.com/popact');
  });
  if (release.source === 'official') {
    const updateDirectory = join(app.getPath('userData'), 'client-updates');
    await rm(updateDirectory, { recursive: true, force: true }).catch(() => {});
    const mac = process.platform === 'darwin' && ['arm64', 'x64'].includes(process.arch);
    const suffix = mac ? 'mac-' + process.arch + '.dmg' : process.platform === 'win32' && process.arch === 'x64' ? 'win-x64.exe' : undefined;
    const updater = new ClientUpdater({
      current: release.version,
      suffix,
      directory: updateDirectory,
      notify: state => {
        if (window && !window.isDestroyed()) window.webContents.send('studio:update-changed', state);
      },
      install: async path => {
        if (mac) {
          await replaceMacApp(path, resolve(dirname(process.execPath), '../..'));
          app.relaunch();
        } else {
          await launchWindowsInstaller(path);
        }
        app.quit();
      }
    }, release.updateBaseUrl ? new UpdateRegistry(release.updateBaseUrl) : undefined);
    handle('check-client-update', () => updater.check());
    handle('install-client-update', () => updater.install());
  }
  let homeVisible = false;
  window.webContents.on('did-start-loading', () => { homeVisible = false; });
  handle('home-visible', (visible: boolean) => { homeVisible = visible === true; });
  handle('list-local-projects', () => workspace.listSummaries());
  handle('unavailable-project-files', () => workspace.listUnavailableProjectFiles());
  async function deleteProject(id: string, expectedRevision?: number) {
    await workspace.deleteProject(id, expectedRevision);
    await covers.remove(id).catch(error => console.warn('Could not remove project cover', error));
    if (!studioWindow.isDestroyed()) studioWindow.webContents.send('studio:project-deleted', id);
  }
  handle('delete-project', (id: string) => deleteProject(id));
  handle('create-project', async (name: string, template?: ProjectTemplate, draftTabKey?: string) => {
    const project = await workspace.create(name, template, draftTabKey ?? true);
    return workspace.projectSummary(project.projectId);
  });
  handle('duplicate-project', (id: string, suffix: string) => workspace.duplicateProject(id, suffix));
  handle('rename-project', async (id: string, name: string) => {
    const summary = await workspace.renameProject(id, name);
    if (!studioWindow.isDestroyed() && !studioWindow.webContents.isDestroyed())
      studioWindow.webContents.send('studio:project-summary-changed', summary);
  });
  handle('import-into-project', (request: ProjectImportRequest) => importIntoProject(workspace, library, async extension => {
    const { canceled, filePaths } = await dialog.showOpenDialog(studioWindow, { properties: ['openFile'],
      filters: [{ name: extension.toUpperCase(), extensions: [extension] }] });
    return canceled ? undefined : filePaths[0];
  }, request));
  handle('show-project-menu', ({ projectId, labels, importsEnabled, x, y }: ProjectMenuOptions) => {
    if (!workspace.isDisplayed(projectId)) return;
    const item = (action: ProjectMenuAction, enabled = true) => ({
      label: labels[action], enabled,
      click: () => {
        if (!studioWindow.isDestroyed() && workspace.isDisplayed(projectId))
          studioWindow.webContents.send('studio:project-menu-action', projectId, action);
      }
    });
    const menu = Menu.buildFromTemplate([item('create'), item('duplicate'), { type: 'separator' },
      item('localModel', importsEnabled), item('cameraPath', importsEnabled), item('libraryModel', importsEnabled)]);
    const zoom = studioWindow.webContents.getZoomFactor();
    return new Promise<void>(resolve => menu.popup({ window: studioWindow,
      x: Math.round(x * zoom), y: Math.round(y * zoom), callback: resolve }));
  });
  handle('select-camera', (id: string, cameraId: string, timelineSelectionId?: string) => workspace.selectCamera(id, cameraId, timelineSelectionId));
  handle('select-object', (id: string, objectId: string | null, toggle?: boolean, materialPart?: string, timelineSelectionId?: string) => workspace.select(id, objectId, true, toggle, materialPart, timelineSelectionId));
  handle('save-softboxes', (edit: unknown) => workspace.update(edit, true));
  handle('set-project-aspect', (edit: unknown) => workspace.update(edit, true));
  handle('save-cinematography', (edit: unknown) => workspace.update(edit, true));
  handle('add-character', (edit: unknown) => workspace.update(edit, true));
  handle('move-object', (edit: unknown) => workspace.update(edit, true));
  handle('list-build-tasks', () => workspace.listBuildTasks());
  handle('dismiss-build-result', (id: string) => workspace.dismissBuildResult(id));
  async function sendAgentDraft(id: string, agent: 'Codex' | 'WorkBuddy', text: string) {
    const draft = workspace.prepareAgentDraft(id, agent, text);
    if (draft.agent === 'WorkBuddy') return clipboard.writeText(draft.text);
    await desktop.open(await resolveCodexDraftUrl(draft.url, isArchived));
  }
  handle('prepare-agent-draft', sendAgentDraft);
  handle('fill-codex-draft', (id: string, text: string) => sendAgentDraft(id, 'Codex', text));
  handle('open-project', async (id: string, completedTaskId?: string, tabKey?: string) => {
    await workspace.open(id, completedTaskId, tabKey);
  });
  handle('close-project', () => workspace.close(true));
  handle('forget-project-tab', (id: string) => workspace.forgetProjectTab(id));
  handle('active-scene', () => workspace.active(true));
  handle('restore-project', (id: string, revision: number, direction: 'undo' | 'redo') =>
    workspace.restore(id, revision, direction));
  const navigation = new PageNavigation(request => window!.webContents.send('studio:open-page', request));
  handle('page-mounted', (request: PageRequest) => navigation.mounted(request));
  const exporter = new ViewportExporter(join(app.getPath('userData'),'exports'), (id, projectId, revision, frame) =>
    window?.webContents.send('studio:export-viewport',id,projectId,revision,frame));
  handle('video-directory', () => gallery.directory());
  handle('choose-video-directory', async () => {
    const current = await gallery.directory();
    const { canceled, filePaths } = await dialog.showOpenDialog(studioWindow, {
      defaultPath: current, properties: ['openDirectory', 'createDirectory']
    });
    return canceled || !filePaths[0] ? current : gallery.setDirectory(filePaths[0]);
  });
  function galleryProject(projectId: string) {
    return workspace.projectSummary(projectId).projectId;
  }
  handle('list-gallery-videos', (projectId: string) => gallery.list(galleryProject(projectId)));
  handle('delete-gallery-item', async (projectId: string, kind: string, id: string) => {
    galleryProject(projectId);
    if (kind === 'frame') return frames.remove(projectId, id);
    if (kind === 'video') {
      await gallery.remove(projectId, id);
      return;
    }
    throw new Error('Invalid gallery item');
  });
  protocol.handle('studio-video', async request => {
    const { host, pathname, searchParams } = new URL(request.url);
    if (host !== 'gallery' || request.method !== 'GET') return new Response(null, { status: 404 });
    try {
      const video = await gallery.file(pathname.slice(1), searchParams.has('project') ? galleryProject(searchParams.get('project')!) : await activeProjectId());
      const range = request.headers.get('Range');
      return await net.fetch(pathToFileURL(video.path).href, {
        headers: range ? { Range: range } : undefined, signal: request.signal
      });
    } catch {
      return new Response(null, { status: 404 });
    }
  });
  handle('save-gallery-video', async (id: string, projectId?: string) => {
    const video = await gallery.file(id, projectId === undefined ? await activeProjectId() : galleryProject(projectId));
    const name = videoFilename(workspace.projectSummary(video.projectId).name, Date.now(), video.format);
    const { canceled, filePath } = await dialog.showSaveDialog(studioWindow, {
      defaultPath: availableVideoPath(join(app.getPath('videos'), name)),
      filters: [{ name: video.format.toUpperCase(), extensions: [video.format] }]
    });
    if (canceled || !filePath || filePath === video.path) return;
    const temporary = join(dirname(filePath), '.studio-copy-' + randomUUID());
    try {
      await copyFile(video.path, temporary);
      await rename(temporary, filePath);
    } finally { await rm(temporary, { force: true }); }
  });
  const movies = new TimelineVideoExporter(gallery, () => workspace.active(),
    (id, revision, frame) => exporter.capture(id, revision, frame), status => {
      if (window && !window.isDestroyed()) window.webContents.send('studio:video-export', status);
    }, videoDiagnostics, () => region);
  video = movies;
  window.webContents.on('render-process-gone', (_event, details) => {
    exporter.failPending('renderer_' + details.reason);
    void movies.stop(`renderer_${details.reason}`, details.exitCode);
  });
  window.webContents.on('did-start-loading', () => {
    exporter.failPending('renderer_reload');
    void movies.stop('renderer_reload');
  });
  const glbDirectory = join(app.getPath('userData'), 'exports');
  const projectPackageFilter = { name: 'PopAct', extensions: ['o3studio'] };
  const blender = new BlenderExport(() => {
    if (!studioWindow.isDestroyed() && !studioWindow.webContents.isDestroyed())
      studioWindow.webContents.send('studio:blender-export-changed');
  });
  handle('import-project-file', async (draftTabKey?: string) => {
    const { canceled, filePaths } = await dialog.showOpenDialog(studioWindow, {
      properties: ['openFile'], filters: [projectPackageFilter]
    });
    if (canceled || !filePaths[0]) return null;
    return workspace.importProjectFile(filePaths[0], draftTabKey);
  });
  async function chooseProjectOutput(projectId: string, extension: 'o3studio' | 'blend') {
    const name = workspace.projectSummary(projectId).name.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
      .slice(0, 100).trim().replace(/[. ]+$/, '');
    const filename = !name || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(name) ? projectId : name;
    const { filePath, canceled } = await dialog.showSaveDialog(studioWindow, {
      defaultPath: join(app.getPath('documents'), filename + '.' + extension),
      filters: [extension === 'o3studio' ? projectPackageFilter : { name: 'Blender', extensions: [extension] }]
    });
    if (canceled || !filePath) return null;
    if (!filePath.toLowerCase().endsWith('.' + extension)) throw new Error('Expected file extension: .' + extension);
    return filePath;
  }
  handle('export-project-file', async (input: unknown) => {
    const { projectId, revision } = exportViewport.parse(input);
    const path = await chooseProjectOutput(projectId, 'o3studio');
    return path ? workspace.exportProjectFile(projectId, revision, path) : null;
  });
  let choosingBlenderOutput = false;
  handle('export-blender-project', async (input: unknown) => {
    const { projectId, revision } = exportViewport.parse(input);
    const { active, receipt } = blender.state(projectId);
    if (choosingBlenderOutput || active)
      throw new Error('A Blender export is already running');
    choosingBlenderOutput = true;
    try {
      if (receipt) blender.dismiss(projectId, receipt.jobId);
      const executable = await findBlender(join(app.getPath('userData'), 'blender-path.txt'), async () => {
        const mac = process.platform === 'darwin';
        const { canceled, filePaths } = await dialog.showOpenDialog(studioWindow, {
          title: mac ? 'Blender.app' : process.platform === 'win32' ? 'Blender.exe' : 'Blender',
          filters: [{ name: 'Blender', extensions: [mac ? 'app' : process.platform === 'win32' ? 'exe' : '*'] }],
          properties: ['openFile']
        });
        return canceled ? undefined : filePaths[0];
      });
      if (!executable) return null;
      const destination = await chooseProjectOutput(projectId, 'blend');
      return destination ? blender.start(workspace, projectId, revision, { executable, destination }) : null;
    } finally {
      choosingBlenderOutput = false;
    }
  });
  handle('blender-export-state', (id: string) => blender.state(id));
  handle('dismiss-blender-export', (id: string, jobId: string) => blender.dismiss(id, jobId));
  handle('cancel-blender-export', (jobId: string) => {
    if (typeof jobId === 'string') return blender.cancel(jobId);
  });
  handle('export-scene-glb', async (input: unknown) => {
    const request = exportGlb.parse(input);
    const { filePath, canceled } = await dialog.showSaveDialog(window!, {
      defaultPath: join(app.getPath('documents'), request.projectId + '.glb'),
      filters: [{ name: 'glTF Binary', extensions: ['glb'] }]
    });
    if (canceled || !filePath) return null;
    return (await exportSceneGlb(workspace, request, glbDirectory, filePath)).path;
  });
  handle('export-timeline', (input: unknown) => movies.start(exportTimeline.parse(input)));
  handle('cancel-video-export', (id: string) => movies.cancel(id));
  handle('reveal-video-export', async (id: string, projectId?: string) => {
    const video = await gallery.file(id, projectId === undefined ? await activeProjectId() : galleryProject(projectId));
    shell.showItemInFolder(video.path);
  });
  handle('viewport-exported', (id: string, result?: ViewportCapture, failure?: string) => exporter.complete(id, result, failure));
  await Promise.all(adapters.map(adapter => adapter.service.start()));
  if (devUrl) await window.loadURL(devUrl.href);
  else await window.loadFile(html);
  const editor = new EditorInspector(id => studioWindow.webContents.send('studio:read-editor-state', id));
  handle('editor-state-result', editor.complete.bind(editor));
  const actions = desktopWorkbenchActions({
    workspace, library, editor, blender, gallery, directory: glbDirectory, deleteProject,
    blenderExecutable: () => findBlender(join(app.getPath('userData'), 'blender-path.txt'), async () => undefined),
    frames, listGenerations: async () => (await Promise.all(adapters.map(adapter => adapter.service.listTasks()))).flat()
  });
  const videoExports = {
    start: movies.start.bind(movies),
    status: movies.status.bind(movies),
    cancel: movies.cancel.bind(movies),
    async startBuild(request: Parameters<typeof movies.start>[0], taskId: string) {
      const { scene, source } = await workspace.snapshotForBuildVideo(request.projectId, request.revision, taskId);
      return movies.startSnapshot(request, {
        scene, open: signal => openVideoSnapshot(devUrl?.href ?? pathToFileURL(html).href, scene, source, signal)
      });
    }
  };
  const server = await startStudioServer(workspace, () => {
    if (!window || window.isDestroyed()) return;
    window.showInactive();
    window.moveTop();
  }, () => ({ workspaceRoot: app.getAppPath(), homeVisible, layoutRestored: !!savedWindow }), (id, revision) => exporter.export(id, revision), skills, page => navigation.open(page), videoExports, glbDirectory,
    () => ({ generation }),
    id => library.exportAsset(id, glbDirectory), path => library.importFile(path), id => codex.confirm(id), agents, {
      ...actions,
      list_media_generation_apis: () => media.listApis(),
      start_media_generation: input => media.start(input),
      get_media_generation: ({ requestId }) => media.get(requestId)
    }, () => app.quit(), dispatchRetest, async ({ projectId, revision, cameraId, timeMs = 0 }, taskId, signal) => {
    const snapshot = taskId ? await workspace.snapshotForBuildVideo(projectId, revision, taskId)
      : workspace.snapshotForVideo(projectId, revision);
    if (!snapshot) throw new StudioError('revision_conflict', 'Read the displayed scene or start a background build.');
    const { scene, source } = snapshot;
    const sample = planStill(scene, timeMs, cameraId);
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(110000)]);
    const viewport = await openVideoSnapshot(devUrl?.href ?? pathToFileURL(html).href, scene, source, deadline);
    try {
      const frame = await withinRenderDeadline(viewport.capture(projectId, revision, sample.frame), 110000, deadline);
      return { ...await exporter.save(projectId, revision, frame), cameraId: sample.cameraId, timeMs };
    } finally {
      viewport.close();
    }
  });
  const unpublishSession = await publishDesktopSession(sessionFile(profile), {
    port: server.port, token: server.token, workspaceRoot: app.getAppPath(), profile: profile ?? null
  });
  app.once('will-quit', event => {
    for (const adapter of adapters) adapter.service.stop();
    library.stop();
    event.preventDefault();
    void Promise.all([unpublishSession(), server.close(), movies.stop(), blender.cancel()]).finally(() => app.quit());
  });
}
if (instance.launch.mcpScript) {
  // A mislaunched stdio server must never notify or become the interactive desktop.
  console.error('[MCP] PopAct received the MCP script in desktop mode. Reconnect using the PopAct MCP launcher.');
  app.exit(1);
} else if (!app.requestSingleInstanceLock(instance)) app.quit();
else {
  app.on('window-all-closed', () => app.quit());
  app.whenReady().then(launch).catch(error => { console.error(error); app.exit(1); });
}
