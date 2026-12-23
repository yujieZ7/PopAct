import type { MediaBridge } from './media-generation';
import type { ProjectAspect } from './shot-aspect';
import type { CodexLaunch } from './codex-launch';
import type { FrameRenderBridge } from './frame-render';
import type { GenerationProfileBridge } from './generation-profiles';
import type { ModelLibraryBridge } from './model-library';
import type { GalleryVideo, VideoExportRequest, VideoExportStatus, VideoFramePng, VideoFrameRequest } from './video-export';
import type { PageRequest } from './navigation';
import type { InstalledSkill, SkillCopy, SkillDocument, SkillImport } from './skills';
import type { QuickStartDraft } from './quick-start-draft';

import type { ObjectTrack } from './object-animation';
import type { Cinematography } from './cinematography';
import type { ModelObject, ModelScene } from './modeling';
import type { GlbMaterialSelection, GlbMaterialEdit } from './glb-material';
import type { AssetInstance, ProjectResource } from './project-assets';

export interface AgentConnection {
  name: string;
  state: 'connected' | 'connecting' | 'disconnected';
  connectedSessions: number;
}

export type DesktopAgent = 'Claude Code' | 'WorkBuddy';

export type Vector3 = [number, number, number];
/** Saved and typed project names, in UTF-16 code units. Shared with the create and rename fields. */
export const maxProjectNameLength = 100;
/**
 * Characters drawn for a project name in the tab and header.
 * Counted in Unicode code points. Project cards show the full name.
 * The saved name, rename field, and hover title stay complete.
 */
export const maxProjectNameDisplayLength = 20;

export function projectNameLabel(name: string) {
  const characters = Array.from(name);
  if (characters.length <= maxProjectNameDisplayLength) return name;
  return characters.slice(0, maxProjectNameDisplayLength).join('') + '…';
}

export type BlenderExportReceipt = { jobId: string } & ({ path: string } | { failed: 'blender' | 'version' });
export interface BlenderExportState {
  active?: { projectId: string; jobId: string };
  receipt?: BlenderExportReceipt;
}

export interface SceneBox {
  objectId?: string; // Older project files acquire IDs when first opened.
  name: string;
  position: Vector3;
  rotation?: Vector3;
  size: Vector3;
  color: string;
}

export type ProjectTemplate = 'empty';

export interface IslandObject {
  objectId: string;
  asset: 'beach-chair';
  name: string;
  position: Vector3;
  scale?: Vector3;
  rotation: Vector3; // Local XYZ Euler angles in degrees.
}

export interface IslandScene {
  hour: number;
  cloudCoverage: number;
  objects: IslandObject[];
}

// Editable scene projection used by the renderer and MCP. The persisted v2 schema is SceneFile.
export interface StudioProject {
  schemaVersion: 1;
  projectId: string;
  revision: number;
  name: string;
  /** Shooting format selected in the project toolbar. Older files acquire it on load. */
  projectAspect?: ProjectAspect;
  boxes: SceneBox[];
  /** Retained when reopening or packaging projects created with viewport bookmarks. */
  savedViews?: CameraView[];
  assetResources?: ProjectResource[];
  assetInstances?: AssetInstance[];
  island?: IslandScene;
  modeling?: ModelScene;
  cinematography?: Cinematography;
}

export interface ProjectSummary extends Pick<StudioProject, 'projectId' | 'name' | 'revision'> {
  sceneStatus?: 'generating' | 'generated';
  objectCount: number;
  updatedAt: number;
}

export type SceneObjectSource = Pick<StudioProject, 'modeling' | 'island' | 'boxes' | 'assetInstances'>;

export function sceneObjects(project: SceneObjectSource) {
  const objects = project.modeling?.objects ?? project.island?.objects ?? project.boxes ?? [];
  return [...objects, ...(project.assetInstances ?? [])];
}

export function objectGroup(object: ReturnType<typeof sceneObjects>[number], root?: ObjectTrack) {
  if ('role' in object && object.role === 'surroundings') return;
  return ('parts' in object && (object.actions?.length || object.characterBinding || object.staticPoses?.length)) || root?.clips?.length ? 'characters' : 'props';
}

export function selectedCharacterId(project: DisplayedProject) {
  const id = project.selectedObjectId;
  if (!id || (project.selectedObjectIds?.length ?? 1) !== 1 || project.selectedMaterial) return;
  const object = sceneObjects(project).find(object => object.objectId === id);
  const root = project.cinematography?.objects?.find(track => track.id === id && !track.part);
  if (object && objectGroup(object, root) === 'characters') return id;
}

export function selectableObjects(project: SceneObjectSource) {
  return [...sceneObjects(project), ...(project.modeling?.softboxes ?? [])];
}

export function summarizeProject(project: StudioProject, updatedAt: number): ProjectSummary {
  const { projectId, name, revision } = project;
  return { projectId, name, revision, updatedAt, objectCount: sceneObjects(project).length };
}

export const viewPresets = ['front', 'back', 'left', 'right', 'isometric'] as const;
export type ViewPreset = typeof viewPresets[number];
export interface Framing { target: Vector3; distance: number }
// Orbit angles in degrees, measured from +Z and the horizontal plane.
export interface CameraView extends Framing {
  projectionOffset?: [number, number];
  clippingEnabled?: boolean; rectified?: boolean; yaw: number; pitch: number; fov?: number; near?: number; far?: number; up?: Vector3;
  gazeOffset?: [yawDegrees: number, pitchDegrees: number];
}
export interface ViewportSnapshot { image: string; camera: CameraView | null }
export interface ViewportPng { png: string; renderedAt: number }
export type ViewportCapture = ViewportPng | VideoFramePng;
export type ViewportCaptureResult = ViewportPng | Promise<VideoFramePng>;
export interface EditorSnapshot extends TimelinePreview {
  projectId: string;
  revision: number;
  cameraId?: string;
  selectedCameraBodyId?: string;
  shootingCameraId?: string;
  activeShotId?: string;
  selectedShotIds: string[];
  selectedObjectIds: string[];
  selectedMaterial?: DisplayedProject['selectedMaterial'];
  cameras: { id: string; name: string; view: import('./camera-focus').ShootingView; aspect?: number }[];
}

export interface TimelinePreview {
  timeMs: number;
  layout: 'editor' | 'shooting' | 'dual';
  playing: boolean;
}
export interface DisplayedProject extends StudioProject {
  agent?: 'Codex' | 'WorkBuddy';
  hasCodexChat?: boolean;
  // Indices refer to objects in this snapshot. Consumers that missed the base revision reconcile in full.
  objectEdit?: { baseRevision: number; indices: number[]; transformsOnly: boolean };
  generating?: boolean;
  history?: { canUndo: boolean; canRedo: boolean };
  selectedMaterial?: { objectId: string; part: string; asset?: GlbMaterialSelection };
  selectedObjectId?: string;
  objectSelectionSequence?: number;
  timelineSelectionId?: string; // Correlates the scene owner with the timeline detail picked in the editor.
  selectedObjectIds?: string[]; // Present for an editable model group. The last member is primary.
  requestedCameraSelection?: { id: string | null; sequence: number };
  requestedTimeline?: TimelinePreview & { revision: number; sequence: number };
  requestedView?: { preset: ViewPreset; sequence: number; framing?: Framing };
}

export type SceneInteraction = Pick<DisplayedProject, 'projectId' | 'revision' | 'selectedObjectId' | 'selectedObjectIds' | 'selectedMaterial' | 'timelineSelectionId' | 'objectSelectionSequence' | 'requestedCameraSelection'
  | 'requestedTimeline' | 'requestedView' | 'generating' | 'history'>;

export type ProjectMenuAction = 'create' | 'duplicate' | 'localModel' | 'cameraPath' | 'libraryModel';
export type ProjectImportSource =
  | { kind: 'localModel' }
  | { kind: 'libraryModel'; localAssetId: string; name: string }
  | { kind: 'cameraPath'; initialCamera?: import('./cinematography').ShootingCamera };
export interface ProjectImportRequest {
  projectId: string;
  expectedRevision: number;
  requestId: string;
  source: ProjectImportSource;
  selectImportedModel?: boolean;
}
export type ProjectImportResult = 'imported' | 'cancelled' | 'changed' | 'fileTooLarge' | 'cameraLimit' | 'invalidPath' | 'failed';
export interface ProjectMenuOptions {
  projectId: string;
  x: number;
  y: number;
  importsEnabled: boolean;
  labels: Record<ProjectMenuAction, string>;
}

export type SceneGlbExportRequest = Pick<StudioProject, 'projectId' | 'revision'> & {
  objectId?: string;
  includeGround?: boolean;
};

export interface StudioBridge extends MediaBridge, FrameRenderBridge, GenerationProfileBridge, ModelLibraryBridge {
  onProjectDeleted(listener: (projectId: string) => void): () => void;
  onSkillsChanged(listener: () => void): () => void;
  onEditorStateRequest(read: () => EditorSnapshot): () => void;
  getHomeAgentSetup(): Promise<import('./home-agents').HomeAgentSetup>;
  listAgentConnections(): Promise<AgentConnection[]>;
  openWorkBuddyAuthorization(): Promise<void | 'configFailed'>;
  openDesktopAgent(agent: DesktopAgent, entry?: 'home', draft?: QuickStartDraft | string): Promise<void | 'configFailed'>;
  startCodexChat(replace?: boolean, draft?: QuickStartDraft | string, verifyOnly?: boolean): Promise<CodexLaunch>;
  getMcpConnection(): Promise<{ command: string; args: string[]; env: Record<string, string> }>;
  getCodexLaunch(): Promise<CodexLaunch>;
  convertAsset(extension: string, bytes: ArrayBuffer): Promise<Uint8Array<ArrayBuffer>>;
  listSkills(): Promise<InstalledSkill[]>;
  readSkill(name: string, copy?: SkillCopy): Promise<SkillDocument>;
  chooseSkill(): Promise<SkillImport | null>;
  installSkill(token: string): Promise<void>;
  setSkillEnabled(name: string, enabled: boolean, copy?: SkillCopy): Promise<void>;
  removeSkill(name: string): Promise<void>;
  readonly opensStartupProject: boolean;
  readonly platform: string;
  videoSnapshot?: {
    read(): Promise<StudioProject>;
    ready(error?: string): void;
  };
  openGitHub(): Promise<void>;
  openProDownload(): Promise<void>;
  releaseVersion: string;
  releaseSource: import('./client-update').ReleaseSource;
  checkClientUpdate(): Promise<import('./client-update').ClientUpdate>;
  installClientUpdate(): Promise<import('./client-update').ClientUpdate>;
  onClientUpdate(listener: (state: import('./client-update').ClientUpdate) => void): () => void;
  onOpenPage(listener: (request: PageRequest) => void): () => void;
  reportPageMounted(request: PageRequest): Promise<void>;
  readonly startsOnHome: boolean;
  reportHomeVisible(visible: boolean): Promise<void>;
  listBuildTasks(): Promise<import('./scene-build').SceneBuildTask[]>;
  onBuildTasks(listener: (tasks: import('./scene-build').SceneBuildTask[]) => void): () => void;
  dismissBuildResult(taskId: string): Promise<void>;
  getActiveScene(): Promise<DisplayedProject | null>;
  openProject(projectId: string, completedTaskId?: string, tabKey?: string): Promise<void>;
  prepareAgentDraft(projectId: string, agent: 'Codex' | 'WorkBuddy', text: string): Promise<void>;
  fillCodexDraft(projectId: string, text: string): Promise<void>;
  importIntoProject(request: ProjectImportRequest): Promise<ProjectImportResult>;
  showProjectMenu(options: ProjectMenuOptions): Promise<void>;
  onProjectMenuAction(listener: (projectId: string, action: ProjectMenuAction) => void): () => void;
  duplicateProject(projectId: string, suffix: string): Promise<ProjectSummary>;
  deleteProject(projectId: string): Promise<void>;
  readProjectCover(projectId: string): Promise<string | null>;
  readModelAsset(request: { projectId: string; revision: number; objectId: string }): Promise<Uint8Array>;
  readProjectResource(projectId: string, resourceId: string): Promise<Uint8Array>;
  readProjectCamera(projectId: string): Promise<CameraView | null>;
  saveProjectCover(projectId: string, snapshot: ViewportSnapshot): boolean;
  closeProject(): Promise<void>;
  forgetProjectTab(id: string): Promise<boolean>;
  exportSceneGlb(request: SceneGlbExportRequest): Promise<string | null>;
  exportBlenderProject(request: { projectId: string; revision: number }): Promise<string | null>;
  getBlenderExportState(projectId: string): Promise<BlenderExportState>;
  onBlenderExportChanged(listener: () => void): () => void;
  dismissBlenderExportReceipt(projectId: string, jobId: string): Promise<void>;
  cancelBlenderExport(jobId: string): Promise<void>;
  exportProjectFile(request: { projectId: string; revision: number }): Promise<string | null>;
  importProjectFile(draftTabKey?: string): Promise<ProjectSummary | null>;
  exportTimeline(request: VideoExportRequest): Promise<VideoExportStatus | null>;
  deleteGalleryItem(projectId: string, kind: 'frame' | 'video', id: string): Promise<void>;
  listGalleryVideos(projectId: string): Promise<GalleryVideo[]>;
  saveGalleryVideo(id: string, projectId?: string): Promise<void>;
  videoDirectory(): Promise<string>;
  chooseVideoDirectory(): Promise<string>;
  cancelVideoExport(id: string): Promise<VideoExportStatus>;
  revealVideoExport(id: string, projectId?: string): Promise<void>;
  onVideoExport(listener: (status: VideoExportStatus) => void): () => void;
  onViewportExport(handler: (projectId: string, revision: number, frame?: VideoFrameRequest) => ViewportCaptureResult | undefined): () => void;
  onSceneInteraction(listener: (state: SceneInteraction) => void): () => void;
  onSceneChanged(listener: (scene: DisplayedProject | null, summary: ProjectSummary | null, openedTab?: string, background?: boolean) => void): () => void;
  listLocalProjects(): Promise<ProjectSummary[]>;
  renameProject(projectId: string, name: string): Promise<void>;
  onProjectSummaryChanged(listener: (summary: ProjectSummary) => void): () => void;
  listUnavailableProjectFiles(): Promise<string[]>;
  selectCamera(projectId: string, cameraId: string, timelineSelectionId?: string): Promise<void>;
  selectObject(projectId: string, objectId: string | null, toggle?: boolean, materialPart?: string, timelineSelectionId?: string): Promise<void>;
  restoreProject(projectId: string, expectedRevision: number, direction: 'undo' | 'redo'): Promise<Cinematography | undefined>;
  saveSoftboxes(edit: { expectedSelectedObjectId?: string; projectId: string; expectedRevision: number; requestId: string;
    environment: { softboxes: NonNullable<ModelScene['softboxes']> } }): Promise<unknown>;
  setProjectAspect(edit: { projectId: string; expectedRevision: number; requestId: string; projectAspect: ProjectAspect }): Promise<unknown>;
  saveCinematography(edit: { projectId: string; expectedRevision: number; requestId: string; cinematography: Cinematography;
    environment?: { softboxes: NonNullable<ModelScene['softboxes']> } }): Promise<unknown>;
  addCharacter(edit: { projectId: string; expectedRevision: number; requestId: string;
    addModels: Omit<import('./modeling').ModelObject, 'objectId'>[]; environment?: { lighting: 'studio' } }): Promise<{ objectIds: string[] }>;
  moveObject(edit: { expectedSelectedMaterial?: { objectId: string; part: string }; projectId: string; expectedSelectedObjectIds?: string[]; expectedSelectedObjectId?: string; expectedRevision: number; requestId: string;
    changes?: { objectId: string; glbMaterial?: GlbMaterialEdit; characterBinding?: ModelObject['characterBinding'] | null;
      saveStaticPose?: NonNullable<ModelObject['staticPoses']>[number]; applyStaticPose?: string; replaceParts?: ModelObject['parts']; removeParts?: string[]; position?: Vector3; rotation?: Vector3; scale?: Vector3; size?: Vector3 }[]; removeObjects?: string[]; removeAssetInstances?: string[] }): Promise<unknown>;
  createProject(name: string, template?: ProjectTemplate, draftTabKey?: string): Promise<ProjectSummary>;
}
