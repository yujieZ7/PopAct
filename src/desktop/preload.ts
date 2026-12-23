// Sandboxed preload runs as a script with Electron's limited require.
const { contextBridge, ipcRenderer }: typeof import('electron') = require('electron');
// The desktop can request navigation before the language bundle or React is ready.
type PageRequest = import('../shared/navigation').PageRequest;
let pendingPage: PageRequest | undefined;
let pageListener: ((request: PageRequest) => void) | undefined;
ipcRenderer.on('studio:open-page', (_event, request: PageRequest) => {
  if (pageListener) pageListener(request);
  else pendingPage = request;
});
const releaseSource = process.argv.find(arg => arg.startsWith('--studio-release-source='))?.slice('--studio-release-source='.length);
const studio: import('../shared/project').StudioBridge = {
  onProjectDeleted: listener => {
    const deleted = (_event: Electron.IpcRendererEvent, projectId: string) => listener(projectId);
    ipcRenderer.on('studio:project-deleted', deleted);
    return () => { ipcRenderer.removeListener('studio:project-deleted', deleted); };
  },
  onSkillsChanged: listener => {
    const changed = () => listener();
    ipcRenderer.on('studio:skills-changed', changed);
    return () => { ipcRenderer.removeListener('studio:skills-changed', changed); };
  },
  onEditorStateRequest: read => {
    const listener = (_event: Electron.IpcRendererEvent, id: string) => {
      void ipcRenderer.invoke('studio:editor-state-result', id, read());
    };
    ipcRenderer.on('studio:read-editor-state', listener);
    return () => { ipcRenderer.removeListener('studio:read-editor-state', listener); };
  },
  freezeFrame: input => ipcRenderer.invoke('studio:freeze-frame', input),
  storeScreenshot: (token, png) => ipcRenderer.invoke('studio:store-screenshot', token, png),
  releaseFrame: id => ipcRenderer.invoke('studio:release-frame', id),
  listFrames: project => ipcRenderer.invoke('studio:list-frames', project),
  readFrameImage: (id, thumbnail, projectId) => ipcRenderer.invoke('studio:read-frame-image', id, thumbnail, projectId),
  saveFrameImage: (id, projectId) => ipcRenderer.invoke('studio:save-frame-image', id, projectId),
  onFramesChanged: listener => {
    const changed = () => listener();
    ipcRenderer.on('studio:frames-changed', changed);
    return () => { ipcRenderer.removeListener('studio:frames-changed', changed); };
  },
  listMediaModels: (kind, provider, key, cursor) => ipcRenderer.invoke('studio:list-media-models', kind, provider, key, cursor),
  mediaSettings: () => ipcRenderer.invoke('studio:media-settings'),
  saveMediaConfiguration: (changes, setting) => ipcRenderer.invoke('studio:save-media-configuration', changes, setting),
  initializeGenerationProfiles: legacy => ipcRenderer.invoke('studio:initialize-generation-profiles', legacy),
  generationProfiles: () => ipcRenderer.invoke('studio:generation-profiles'),
  listFalModelInputs: (kind, ids) => ipcRenderer.invoke('studio:list-fal-model-inputs', kind, ids),
  listNativeGenerationModels: (provider, profileId, key) => ipcRenderer.invoke('studio:list-native-generation-models', provider, profileId, key),
  saveGenerationProfile: (profile, key, access) => ipcRenderer.invoke('studio:save-generation-profile', profile, key, access),
  saveGenerationProfiles: batch => ipcRenderer.invoke('studio:save-generation-profiles', batch),
  readModelAsset: request => ipcRenderer.invoke('studio:read-model-asset', request),
  readProjectResource: (projectId, resourceId) => ipcRenderer.invoke('studio:read-project-resource', projectId, resourceId),
  listGeneratingAssets: () => ipcRenderer.invoke('studio:list-generating-assets'),
  retryAssetDownload: taskId => ipcRenderer.invoke('studio:retry-asset-download', taskId),
  onGeneratingAssetsChanged: listener => {
    const changed = () => listener();
    ipcRenderer.on('studio:generating-assets-changed', changed);
    return () => { ipcRenderer.removeListener('studio:generating-assets-changed', changed); };
  },
  onModelLibraryRequest: handler => {
    const listener = async (_event: Electron.IpcRendererEvent, id: string, request: import('../shared/model-library').ModelLibraryRequest) => {
      try {
        const result = await handler(request);
        await ipcRenderer.invoke('studio:model-library-result', id, result);
      } catch (error) {
        const code = error instanceof Error ? error.message : '';
        await ipcRenderer.invoke('studio:model-library-result', id, null,
          ['IMPORT_FAILED', 'STORAGE_FAILED', 'FILE_TOO_LARGE', 'LOCAL_ASSET_UNAVAILABLE'].includes(code) ? code : 'LIBRARY_UNAVAILABLE');
      }
    };
    ipcRenderer.on('studio:model-library-request', listener);
    return () => { ipcRenderer.removeListener('studio:model-library-request', listener); };
  },
  getHomeAgentSetup: () => ipcRenderer.invoke('studio:home-agent-setup'),
  listAgentConnections: () => ipcRenderer.invoke('studio:agent-connections'),
  openWorkBuddyAuthorization: () => ipcRenderer.invoke('studio:open-workbuddy-authorization'),
  openDesktopAgent: (agent, entry, draft) => ipcRenderer.invoke('studio:open-desktop-agent', agent, entry, draft),
  startCodexChat: (replace, draft, verifyOnly) => ipcRenderer.invoke('studio:start-codex-chat', replace, draft, verifyOnly),
  getMcpConnection: () => ipcRenderer.invoke('studio:mcp-connection'),
  getCodexLaunch: () => ipcRenderer.invoke('studio:codex-launch'),
  convertAsset: (extension, bytes) => ipcRenderer.invoke('studio:convert-asset', extension, bytes),
  listSkills: () => ipcRenderer.invoke('studio:list-skills'),
  readSkill: (name, copy) => ipcRenderer.invoke('studio:read-skill', name, copy),
  chooseSkill: () => ipcRenderer.invoke('studio:choose-skill'),
  installSkill: token => ipcRenderer.invoke('studio:install-skill', token),
  setSkillEnabled: (name, enabled, copy) => ipcRenderer.invoke('studio:set-skill-enabled', name, enabled, copy),
  removeSkill: name => ipcRenderer.invoke('studio:remove-skill', name),
  opensStartupProject: process.argv.includes('--studio-open-project'),
  platform: process.platform,
  openGitHub: () => ipcRenderer.invoke('studio:open-github'),
  openProDownload: () => ipcRenderer.invoke('studio:open-pro-download'),
  releaseVersion: process.argv.find(arg => arg.startsWith('--studio-release='))!.slice('--studio-release='.length),
  releaseSource: releaseSource === 'official' || releaseSource === 'source' || releaseSource === 'self-built' ? releaseSource : 'unknown',
  checkClientUpdate: () => ipcRenderer.invoke('studio:check-client-update'),
  installClientUpdate: () => ipcRenderer.invoke('studio:install-client-update'),
  onClientUpdate: listener => {
    const changed = (_event: Electron.IpcRendererEvent, state: import('../shared/client-update').ClientUpdate) => listener(state);
    ipcRenderer.on('studio:update-changed', changed);
    return () => { ipcRenderer.removeListener('studio:update-changed', changed); };
  },
  onOpenPage: listener => {
    pageListener = listener;
    if (pendingPage) { listener(pendingPage); pendingPage = undefined; }
    return () => { if (pageListener === listener) pageListener = undefined; };
  },
  reportPageMounted: request => ipcRenderer.invoke('studio:page-mounted', request),
  startsOnHome: process.argv.includes('--studio-home'),
  reportHomeVisible: visible => ipcRenderer.invoke('studio:home-visible', visible),
  getActiveScene: () => ipcRenderer.invoke('studio:active-scene'),
  listBuildTasks: () => ipcRenderer.invoke('studio:list-build-tasks'),
  dismissBuildResult: id => ipcRenderer.invoke('studio:dismiss-build-result', id),
  onBuildTasks: listener => {
    const changed = (_event: Electron.IpcRendererEvent, tasks: Parameters<typeof listener>[0]) => listener(tasks);
    ipcRenderer.on('studio:build-tasks', changed);
    return () => { ipcRenderer.removeListener('studio:build-tasks', changed); };
  },
  openProject: (id, completedTaskId, tabKey) => ipcRenderer.invoke('studio:open-project', id, completedTaskId, tabKey),
  prepareAgentDraft: (id, agent, text) => ipcRenderer.invoke('studio:prepare-agent-draft', id, agent, text),
  fillCodexDraft: (id, text) => ipcRenderer.invoke('studio:fill-codex-draft', id, text),
  importIntoProject: request => ipcRenderer.invoke('studio:import-into-project', request),
  showProjectMenu: options => ipcRenderer.invoke('studio:show-project-menu', options),
  onProjectMenuAction: listener => {
    const action = (_event: Electron.IpcRendererEvent, ...args: Parameters<typeof listener>) => listener(...args);
    ipcRenderer.on('studio:project-menu-action', action);
    return () => { ipcRenderer.removeListener('studio:project-menu-action', action); };
  },
  duplicateProject: (id, suffix) => ipcRenderer.invoke('studio:duplicate-project', id, suffix),
  renameProject: (id, name) => ipcRenderer.invoke('studio:rename-project', id, name),
  onProjectSummaryChanged: listener => {
    const changed = (_event: Electron.IpcRendererEvent, summary: Parameters<typeof listener>[0]) => listener(summary);
    ipcRenderer.on('studio:project-summary-changed', changed);
    return () => { ipcRenderer.removeListener('studio:project-summary-changed', changed); };
  },
  deleteProject: id => ipcRenderer.invoke('studio:delete-project', id),
  readProjectCover: id => ipcRenderer.invoke('studio:read-project-cover', id),
  readProjectCamera: id => ipcRenderer.invoke('studio:read-project-camera', id),
  saveProjectCover: (id, snapshot) => ipcRenderer.sendSync('studio:save-project-cover', id, snapshot),
  closeProject: () => ipcRenderer.invoke('studio:close-project'),
  forgetProjectTab: id => ipcRenderer.invoke('studio:forget-project-tab', id),
  listLocalProjects: () => ipcRenderer.invoke('studio:list-local-projects'),
  listUnavailableProjectFiles: () => ipcRenderer.invoke('studio:unavailable-project-files'),
  selectCamera: (id, cameraId, timelineSelectionId) => ipcRenderer.invoke('studio:select-camera', id, cameraId, timelineSelectionId),
  selectObject: (id, objectId, toggle, materialPart, timelineSelectionId) => ipcRenderer.invoke('studio:select-object', id, objectId, toggle, materialPart, timelineSelectionId),
  restoreProject: (id, revision, direction) => ipcRenderer.invoke('studio:restore-project', id, revision, direction),
  saveSoftboxes: edit => ipcRenderer.invoke('studio:save-softboxes', edit),
  setProjectAspect: edit => ipcRenderer.invoke('studio:set-project-aspect', edit),
  saveCinematography: edit => ipcRenderer.invoke('studio:save-cinematography', edit),
  addCharacter: edit => ipcRenderer.invoke('studio:add-character', edit),
  moveObject: edit => ipcRenderer.invoke('studio:move-object', edit),
  createProject: (name, template, draftTabKey) => ipcRenderer.invoke('studio:create-project', name, template, draftTabKey),
  exportSceneGlb: request => ipcRenderer.invoke('studio:export-scene-glb', request),
  exportBlenderProject: request => ipcRenderer.invoke('studio:export-blender-project', request),
  getBlenderExportState: id => ipcRenderer.invoke('studio:blender-export-state', id),
  onBlenderExportChanged: listener => {
    const changed = () => listener();
    ipcRenderer.on('studio:blender-export-changed', changed);
    return () => { ipcRenderer.removeListener('studio:blender-export-changed', changed); };
  },
  dismissBlenderExportReceipt: (id, jobId) => ipcRenderer.invoke('studio:dismiss-blender-export', id, jobId),
  cancelBlenderExport: jobId => ipcRenderer.invoke('studio:cancel-blender-export', jobId),
  exportProjectFile: request => ipcRenderer.invoke('studio:export-project-file', request),
  importProjectFile: draftTabKey => ipcRenderer.invoke('studio:import-project-file', draftTabKey),
  exportTimeline: request => ipcRenderer.invoke('studio:export-timeline', request),
  deleteGalleryItem: (projectId, kind, id) => ipcRenderer.invoke('studio:delete-gallery-item', projectId, kind, id),
  listGalleryVideos: projectId => ipcRenderer.invoke('studio:list-gallery-videos', projectId),
  saveGalleryVideo: (id, projectId) => ipcRenderer.invoke('studio:save-gallery-video', id, projectId),
  videoDirectory: () => ipcRenderer.invoke('studio:video-directory'),
  chooseVideoDirectory: () => ipcRenderer.invoke('studio:choose-video-directory'),
  cancelVideoExport: id => ipcRenderer.invoke('studio:cancel-video-export', id),
  revealVideoExport: (id, projectId) => ipcRenderer.invoke('studio:reveal-video-export', id, projectId),
  onVideoExport: listener => {
    const changed = (_event: Electron.IpcRendererEvent, status: import('../shared/video-export').VideoExportStatus) => listener(status);
    ipcRenderer.on('studio:video-export', changed);
    return () => { ipcRenderer.removeListener('studio:video-export', changed); };
  },
  onViewportExport: handler => {
    const listener = async (_event: Electron.IpcRendererEvent, id: string, projectId: string, revision: number, frame?: import('../shared/video-export').VideoFrameRequest) => {
      let result;
      let failure: string | undefined;
      try { result = await handler(projectId, revision, frame); }
      catch (error) { failure = error instanceof Error ? error.message : String(error); }
      void ipcRenderer.invoke('studio:viewport-exported', id, result, failure);
    };
    ipcRenderer.on('studio:export-viewport', listener);
    return () => { ipcRenderer.removeListener('studio:export-viewport', listener); };
  },
  onSceneInteraction: listener => {
    const changed = (_event: Electron.IpcRendererEvent, state: import('../shared/project').SceneInteraction) => listener(state);
    ipcRenderer.on('studio:scene-interaction', changed);
    return () => { ipcRenderer.removeListener('studio:scene-interaction', changed); };
  },
  onSceneChanged: listener => {
    const changed = (_event: Electron.IpcRendererEvent, ...args: Parameters<typeof listener>) => listener(...args);
    ipcRenderer.on('studio:scene-changed', changed);
    return () => { ipcRenderer.removeListener('studio:scene-changed', changed); };
  }
};
if (process.argv.includes('--studio-video-snapshot')) {
  studio.videoSnapshot = {
    read: () => ipcRenderer.invoke('studio:video-snapshot'),
    ready: error => ipcRenderer.send('studio:video-snapshot-ready', error)
  };
}
// Keep this formatter in the preload script so sandboxed windows can log before the UI mounts.
const sourceColors = { FrameRender: '#155e75', VideoExport: '#9a3412' };
const eventColors = {
  request: '#1d4ed8', response: '#166534', started: '#1d4ed8', finished: '#166534',
  skipped: '#475569', warning: '#92400e', cancelled: '#92400e', failed: '#b91c1c'
};
type ConsoleEvent = keyof typeof eventColors;

function studioConsole(source: keyof typeof sourceColors, event: ConsoleEvent, summary: string, detail: unknown) {
  const badge = 'color:#fff;font-weight:600;border-radius:3px;padding:1px 4px;background:';
  const level = event === 'failed' ? 'error' : event === 'cancelled' || event === 'warning' ? 'warn' : 'info';
  // Keep dynamic text outside the format string, including percent escapes in URLs.
  console[level](`%c⬡ PopAct%c %c[${source}]%c %c${event.toUpperCase()}%c %s`,
    badge + '#18212f', '', badge + sourceColors[source], '', badge + eventColors[event], '', summary, detail);
}

ipcRenderer.on('studio:video-diagnostic', (_event, entry: import('./video-export-diagnostics').VideoDiagnosticEntry) => {
  const summary = [entry.stage, entry.jobId];
  if (entry.frame !== undefined) summary.push('frame ' + entry.frame);
  if (entry.reason) summary.push(entry.reason);
  studioConsole('VideoExport', entry.event, summary.join(' · '), entry);
});
contextBridge.exposeInMainWorld('studio', studio);
