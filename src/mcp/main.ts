import { workbenchTools } from '../runtime/workbench-tools';
import { launchDetails, mcpConnection, windowRoutes, type McpConnection, type WindowCaller, type WindowTool } from '../runtime/window-activation';
import { agentDisplayName } from '../runtime/agent-connections';
import { originatingChat } from '../runtime/project-agent-chat';
import { developmentElectron } from '../desktop/dev-electron';
import { maxDecalPngBytes, modeledScene } from '../shared/modeling';
import { retrySceneEdit } from './retry-scene-edit';
import { blenderMappingInput, blenderModelingWorkflow, mapBlenderModel } from '../shared/blender-model-mapping';
import { maxAssetMiB } from '../shared/asset-limits';
import { buildOutcome, buildProgress } from '../shared/scene-build';
import { randomUUID } from 'node:crypto';
import { sidebarPages, type StudioPage } from '../shared/navigation';
import { execFile, spawn } from 'node:child_process';
import { access, open, readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { isJSONRPCResultResponse, type JSONRPCMessage, type RequestId } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { createProject, exportGlb, exportTimeline, exportViewportStill, previewTimeline, projectId, selectObject, setView, updateScene } from '../runtime/edit';
import { scenePython } from '../runtime/scene-python';
import { skillName } from '../shared/skills';
import { retestInstructions } from '../shared/retest-instructions';
import { createStudioConnection, isStudioOffline, StudioTargetConflict } from './studio-connection';
import { generateModel, getGeneration, inspectGeneration, quoteGeneration, startGeneration } from '../runtime/model-generation-input';

const root = resolve(__dirname, '../../..');
const server = new McpServer({ name: 'popact', title: 'PopAct', version: '0.1.0' }, {
  instructions: 'Use the PopAct MCP tools for all project and scene operations. Keep the user in their conversation. ' +
    retestInstructions + ' ' +
    'At the start of each PopAct creative task, use list_skills to discover enabled workflows. ' +
    'When a description matches, use get_skill to read its instructions before working on the scene. ' +
    'For product presentation videos, read product-video-orchestration before planning shots. At the transition from layout to camera authoring, read studio-camera-motion before writing shots. Supply projectAspect to create_project for a specified delivery frame. ' +
    'For local PopAct exports use export_viewport for stills and export_timeline for videos. Do not run or script Blender rendering for previews, stills or videos. Name Blender when asked or needed for setup, path selection or troubleshooting. ' +
    'When a user or Skill references Blender modeling code, read its original calls and get_blender_modeling_workflow to map them into editable PopAct geometry. ' +
    'Use the saved default for each generation capability. If it is unavailable or incompatible, ask before changing its model or provider. Do not switch automatically based on a skill preference. ' +
    'For third-party image and video generation, use list_media_generation_apis, start_media_generation and get_media_generation. ' +
    'For a requested 3D generation use start_3d_generation with the active skill. Use list_3d_generation_apis to resolve a named configuration and quote_3d_generation for quote-only requests. ' +
    'If none match, continue with the applicable PopAct tools. ' +
    'For a scene build, use create_project with generating:true or call set_scene_generation(active:true) before preparing batches for an existing project. ' +
    'Use report_scene_progress with the returned taskId, increasing sequence numbers, and a short named step plan. Update it when work starts or finishes. ' +
    'If the user leaves the project, use get_active_scene with its projectId and continue project-scoped edits without changing their page. ' +
    'Do not call open_project to open, show, or switch a project. Only the user opens a project from the window, and open_project leaves their page unchanged. ' +
    'End using set_scene_generation(active:false, taskId, outcome) with completed, failed or cancelled and a brief failure reason when applicable. ' +
    'Inspect and export verification frames while generation is active. Finish with set_scene_generation(active:false) so the user can orbit and edit immediately. Also end generation on failure or cancellation. ' +
    'Treat the setting as part of every scene build, including a brief consisting only of a subject, an action or an image. Read the user prompt and every supplied reference image together. Use details already present, then infer and build the rest in the same pass as the subject. Proceed without asking the user to choose a setting, supply a background, opt in or approve an environment plan. Carry an existing setting forward when adding to a scene. Honor intentional isolation, plain backgrounds and the scope of object-only edits. ' +
    'Author the surrounding geometry as named editable models in the same build batches as the subject. Extend sightlines past the set on all sides, including the reverse view. Keep intended focal areas as subjects and mark peripheral scenery with role surroundings. Before finalizing, verify the wide view, reverse angle and shot views for exposed platform edges or gaps. ' +
    'For subjects and surroundings alike, create one named model per independently selectable and movable object instance. A streetlight owns its pole and shade, a bench its seat and legs, and a tree its trunk and canopy. Give each instance its own pivot and express all components in its local coordinates. When a generator returns geometry chunks, assemble them by their source object, or append them to its object ID over multiple requests. ' +
    'In exteriors use continuous ground or water through the horizon. Place local surfaces where their visible material boundary belongs. Follow paths, streets or terrain beyond the reference into their natural destinations. Inspect from several subject-widths away and from the reverse direction for a rectangular base, an isolated ring of scenery or a road cut off in open space. Repair visible seams and use set_view with explicit framing for verification. ' +
    'Every scene build must deliver an editable camera sequence framed for the final layout. Animate props and scenery when the brief or shot calls for motion. ' +
    'Use an object track for whole-model motion and part tracks for articulated motion, such as a car following a track or a gate swinging on its hinge. ' +
    'For each character, pair a timed root trajectory from its placed position with an appropriate body action visible during its shot. ' +
    'Set pathMode (linear or curve) and timed world-space position/rotation keys on its root objects track. Use coincident endpoints for in-place actions. Coordinate model action clips or articulated part keys with the trajectory. ' +
    'Read the latest layout, IDs and timeline with get_active_scene. Merge cameras, shots and animation tracks in one update_scene.cinematography edit, preserving existing work. Read back the saved timeline and verify that each authored movement and action is visible at the intended time in its shot. ' +
    'Use open_popact only when the user explicitly asks to launch, show or focus the desktop client. ' +
    'Use quit_popact only when the user explicitly asks to quit or restart PopAct. For a restart, wait for quit_popact before calling open_popact. ' +
    'If PopAct is offline during an edit, report that to the user. Do not fall back to desktop automation, mouse input or screen capture.'
});
const { request, profileForLaunch } = createStudioConnection(root);

// The desktop owns the lock. Renew it across planning and inter-batch pauses.
const generationOwner = randomUUID();
const builds = new Map<string, string>();
function generationPhase(projectId: string, phase: 'begin' | 'automatic' | 'renew' | 'end',
  ending?: { taskId?: string; outcome?: string; reason?: string }) {
  return request('/v1/scene/generation', { projectId, owner: generationOwner, phase, ...ending });
}
const renewBuilds = setInterval(() => {
  for (const [id, taskId] of builds) void generationPhase(id, 'renew').then(state => {
    if (!state.owned && builds.get(id) === taskId) builds.delete(id);
  }).catch(() => {});
}, 20000);
renewBuilds.unref();
// Flush the disconnect receipt before closing this client's stdio transport.
class StudioTransport extends StdioServerTransport {
  disconnectRequest?: RequestId;

  override async send(message: JSONRPCMessage) {
    await super.send(message);
    if (isJSONRPCResultResponse(message) && message.id === this.disconnectRequest) await this.close();
  }
}

const transport = new StudioTransport();
const presenceId = randomUUID();
const mcpLaunch = launchDetails();
let heartbeat: NodeJS.Timeout | undefined;
let presence = Promise.resolve();
function reportPresence(name: string, online: boolean) {
  // Serialize the final disconnect after any heartbeat already in flight.
  const caller = connectionSource(name);
  const reported = presence.then(() => request('/v1/agents/presence', { sessionId: presenceId, name, online }, 2500, undefined, { caller }));
  presence = reported.then(() => {}, () => {}); // PopAct may start after the agent, or restart between heartbeats.
  return reported;
}
let presenceName: string | undefined;
server.server.oninitialized = () => {
  const client = server.server.getClientVersion();
  if (!client || heartbeat) return;
  const name = agentDisplayName(client, process.env.STUDIO_MCP_AGENT);
  if (!name) return;
  presenceName = name;
  reportPresence(name, true);
  heartbeat = setInterval(() => reportPresence(name, true), 10_000);
  heartbeat.unref();
};
server.server.onclose = () => {
  clearInterval(heartbeat);
  if (presenceName) reportPresence(presenceName, false);
  clearInterval(renewBuilds);
  for (const [id, taskId] of builds) void generationPhase(id, 'end', { taskId, outcome: 'interrupted' }).catch(() => {});
  builds.clear();
};

function connectionSource(name: string | undefined): McpConnection {
  return { agent: mcpConnection.shape.agent.safeParse(name).data ?? 'unknown', sessionId: presenceId, process: mcpLaunch };
}

function toolCaller(tool: WindowTool, thread: unknown): WindowCaller {
  return { ...connectionSource(presenceName), tool, threadId: z.uuid().safeParse(thread).data };
}

function requestWindow(caller: WindowCaller, payload: unknown, buildId?: string) {
  return request(windowRoutes[caller.tool], payload, undefined, buildId, { caller });
}

async function focusIfRunning(caller: WindowCaller) {
  try { return await requestWindow(caller, {}); }
  catch (error) { if (error instanceof StudioTargetConflict) throw error; }
}

async function desktopCommand(): Promise<{ executable: string; args: string[] }> {
  // The installed MCP launcher runs this server with the app's own Electron binary.
  const resources = process.platform === 'darwin' ? '../Resources' : 'resources';
  if (process.versions.electron && root === resolve(dirname(process.execPath), resources, 'app')) {
    return { executable: process.execPath, args: [] };
  }
  const electronDir = dirname(require.resolve('electron/package.json'));
  const executable = await readFile(join(electronDir, 'path.txt'), 'utf8').catch(() => {
    throw new Error('Electron development binary missing. Run node node_modules/electron/install.js in the checkout.');
  });
  const path = await developmentElectron(root, join(electronDir, 'dist', executable.trim()));
  return { executable: path, args: [root] };
}

async function launchStudio(caller: WindowCaller, initialPage?: 'home') {
  const running = await focusIfRunning(caller);
  if (running) return running;
  await access(join(root, 'dist/renderer/index.html')).catch(() => { throw new Error('Run npm run build before launching PopAct.'); });
  const { executable, args } = await desktopCommand();
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.STUDIO_RENDERER_URL;
  delete env.STUDIO_OPEN_PROJECT;
  delete env.STUDIO_PROJECT_FILE;
  const profile = profileForLaunch(env.STUDIO_USER_DATA);
  if (profile === undefined) delete env.STUDIO_USER_DATA;
  else env.STUDIO_USER_DATA = profile;
  if (initialPage === 'home') args.push('--studio-home');
  const desktop = spawn(executable, args, {
    cwd: root, detached: true, stdio: 'ignore', env
  });
  let failure: Error | undefined;
  desktop.once('error', err => { failure = err; });
  desktop.once('exit', (code, signal) => {
    if (code !== 0) failure = new Error('PopAct exited during launch: ' + (signal ?? code));
  });
  desktop.unref();
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    if (failure) throw failure;
    await delay(150);
    const ready = await focusIfRunning(caller);
    if (ready) return ready;
  }
  throw new Error('PopAct did not become ready within 20 seconds.');
}

async function openStudio(caller: WindowCaller, initialPage?: 'home', page?: StudioPage) {
  const { arrangeOnWake, ...ready } = await launchStudio(caller, initialPage);
  if (page) {
    const navigation = await request('/v1/navigation', { page });
    Object.assign(ready, navigation);
  }
  if (process.platform !== 'darwin') return ready;
  // A live older runtime cannot grant a first-wake claim. Preserve its current layout.
  if (arrangeOnWake !== true) return { ...ready, layout: 'preserved' };
  try {
    const { stdout } = await promisify(execFile)(join(__dirname, 'window-layout'), [
      String(ready.pid)
    ], { timeout: 10000 });
    const status = stdout.trim();
    return status === 'side_by_side' ? { ...ready, layout: status }
      : { ...ready, layout: 'unavailable', reason: status };
  } catch {
    return { ...ready, layout: 'unavailable', reason: 'Window layout helper failed. Run npm run build:node and retry.' };
  }
}

async function quitStudio() {
  let pid: number;
  try {
    ({ pid } = z.object({ pid: z.number().int().positive() }).parse(await request('/v1/quit', {})));
  } catch (error) {
    if (isStudioOffline(error)) return { status: 'already_offline' };
    throw error;
  }
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    try {
      // Signal zero checks liveness while the desktop finishes cleanup and releases its instance lock.
      process.kill(pid, 0);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ESRCH') return { status: 'exited', pid };
      throw error;
    }
    await delay(100);
  }
  throw new Error('PopAct acknowledged the quit request but its process is still running.');
}

function result(data: unknown) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(data) }] };
}
const empty = z.strictObject({});
for (const [name, config] of Object.entries(workbenchTools)) {
  server.registerTool(name, config, async args => {
    try {
      const buildId = name === 'export_project_file' && 'projectId' in args && typeof args.projectId === 'string'
        ? builds.get(args.projectId) : undefined;
      return result(await request('/v1/workbench/' + name, args, 300000, buildId));
    } catch (error) {
      if (name === 'get_popact_status' && isStudioOffline(error)) return result({ online: false });
      throw error;
    }
  });
}
server.registerTool('disconnect_popact', {
  description: 'Disconnect only this MCP session from PopAct on explicit request. The workbench stays open and other sessions stay connected. Reconnect the MCP server in the host to use it again.',
  inputSchema: empty
}, async (_args, extra) => {
  if (transport.disconnectRequest !== undefined) throw new Error('This MCP session is already disconnecting.');
  transport.disconnectRequest = extra.requestId;
  clearInterval(heartbeat);
  const name = presenceName;
  presenceName = undefined;
  if (name) {
    try {
      const receipt = await reportPresence(name, false);
      return result({ disconnected: true, workbenchConfirmed: true, agentConnections: receipt.agentConnections });
    } catch {
      // The transport still closes if the desktop is offline. Its presence lease will expire.
    }
  }
  return result({ disconnected: true, workbenchConfirmed: false });
});
server.registerTool('open_popact', { description: 'Launch or focus PopAct only on explicit user request. Set page to home, plugins (Skills), api (service settings), assets or projects to navigate on launch or in the current window. The returned page is confirmed by the renderer. Omit page to keep the current view. Do not use it to open a project; the user opens projects from the window. Legacy initialPage only sets the cold-start home screen. Report the reason if macOS layout is unavailable.',
  inputSchema: z.strictObject({ page: z.enum(sidebarPages).optional(), initialPage: z.literal('home').optional() }) },
  async ({ initialPage, page }, extra) => result(await openStudio(toolCaller('open_popact', extra._meta?.threadId), initialPage, page)));
server.registerTool('quit_popact', {
  description: 'Quit the PopAct desktop client on explicit request. Waits for the desktop process to exit and keeps the MCP session connected. For a restart, call open_popact after this tool succeeds.',
  inputSchema: empty
}, async () => result(await quitStudio()));
server.registerTool('get_blender_modeling_workflow', {
  description: 'Discover supported mappings and the workflow for modeling calls in original bpy scripts.',
  inputSchema: empty, annotations: { readOnlyHint: true }
}, async () => result(blenderModelingWorkflow));
server.registerTool('map_blender_model', {
  description: 'Map verified bpy modeling parameters and independent placements into editable PopAct addModels, or return an internal diagnostic. This does not edit a project.',
  inputSchema: blenderMappingInput, annotations: { readOnlyHint: true }
}, async args => result(mapBlenderModel(args)));
server.registerTool('list_skills', { description: 'Discover enabled PopAct skills, or list all installed skills with source and enabled state.',
  inputSchema: z.strictObject({ includeDisabled: z.boolean().optional() }), annotations: { readOnlyHint: true } },
  async ({ includeDisabled }) => result(await request(includeDisabled ? '/v1/skills/all' : '/v1/skills')));
server.registerTool('get_skill', { description: 'Read an enabled skill by its listed name. Resolve package-relative references against the returned local directory.',
  inputSchema: z.strictObject({ name: skillName, source: z.literal('local').optional() }), annotations: { readOnlyHint: true } },
  async args => result(await request('/v1/skills/read', args)));
server.registerTool('list_projects', { description: 'List available local projects with their IDs and revisions.', inputSchema: z.strictObject({
  launchId: z.uuid().optional().describe('Only pass the launch ID supplied in a new chat opened by PopAct.')
}), annotations: { readOnlyHint: true } },
  async ({ launchId }, extra) => {
    if (launchId) return result(await request('/v1/agent-launches/confirm', { launchId }));
    const chat = originatingChat(server.server.getClientVersion(), extra._meta?.threadId, process.env.STUDIO_MCP_AGENT);
    return result(await request('/v1/projects', undefined, undefined, undefined, { codexThreadId: chat?.agent === 'Codex' ? chat.threadId : undefined }));
  });
server.registerTool('list_local_models', {
  description: 'List local GLB models available for placement, including their names and localAssetIds. Reuse a suitable model before quoting a new generation.',
  inputSchema: empty, annotations: { readOnlyHint: true }
}, async () => result(await request('/v1/assets/models')));
server.registerTool('import_local_model', {
  description: `Import a self-contained local model GLB by absolute path, up to ${maxAssetMiB} MiB. Returns localAssetId and a sourceInstance for update_scene.addAssetInstances.instances that preserves the file coordinates and scale. Reimporting identical bytes reuses the asset.`,
  inputSchema: z.strictObject({ path: z.string().min(1).max(4096) })
}, async args => result(await request('/v1/assets/import-model', args, 120000)));
server.registerTool('export_local_model', {
  description: 'Export an existing library GLB for local 3D tools. Returns its local path, size and SHA-256. Use the localAssetId from a stored generation or list_local_models.',
  inputSchema: z.strictObject({ localAssetId: z.string().regex(/^[a-zA-Z0-9_-]{1,160}$/) })
}, async args => result(await request('/v1/assets/export-model', args, 60000)));
server.registerTool('list_3d_generation_apis', {
  description: 'List enabled third-party 3D APIs and models with their supported input modes. The saved default is marked default=true when available.',
  inputSchema: empty, annotations: { readOnlyHint: true }
}, async () => result(await request('/v1/model-generation/apis', undefined, 60000)));
server.registerTool('start_3d_generation', {
  description: 'Start 3D generation from text or reference images. Supply the active skill name and source from list_skills. PopAct uses the saved default unless the user specifies or approves another model or provider. ' +
    'The selected provider bills its API key owner. Keep requestId for recovery. Use target to select an API, and expectedProvider when attaching an image.',
  inputSchema: startGeneration
}, async (args, { signal }) => result(await request('/v1/model-generation/start', args,
  args.mode === 'image' ? null : 90_000, undefined, { signal })));
server.registerTool('quote_3d_generation', {
  description: 'Prepare a 3D model generation using the saved default. Ask before switching models or providers. Pass the active skill from list_skills and use target for an explicit override. Returns the chosen model, configuration and billing details.',
  inputSchema: quoteGeneration
}, async (args, { signal }) => result(await request('/v1/model-generation/quote', args,
  args.mode === 'image' ? null : 30_000, undefined, { signal })));
server.registerTool('generate_3d_model', {
  description: 'Submit a model generation with the provider and billing terms of its quote. Include targetProjectId for scene work. Recover a submission with unknown outcome using the original requestId and quoteId. If the error includes requote: true, obtain a new quote and submit it with a new requestId. Returns an asynchronous task ID.',
  inputSchema: generateModel
}, async args => result(await request('/v1/model-generation/generate', args, 60000)));
server.registerTool('get_3d_generation', {
  description: 'Read an accepted task and local delivery progress. For a failed Responses task, refreshFailure reads its upstream failure category without resubmitting. After the file has entered the PopAct library, use its localAssetId to place instances in the intended project.',
  inputSchema: inspectGeneration, annotations: { readOnlyHint: true }
}, async args => result(await request('/v1/model-generation/task', args, 30000)));
server.registerTool('retry_3d_download', {
  description: 'Retry local delivery of an already generated custom-provider model using its original task ID. This does not submit a generation.',
  inputSchema: getGeneration
}, async args => result(await request('/v1/model-generation/retry-download', args, 30000)));
server.registerTool('create_project', {
  description: 'Create an empty local project. For a scene brief, use update_scene.addModels to build from the available text or image. Do not call open_project; the user opens the project from the window. Use generating:true for a scene build and false for a standalone empty project.',
  inputSchema: createProject.extend({ generating: z.boolean().optional() })
}, async ({ generating, ...args }) => {
  const project = await request('/v1/projects', args);
  if (generating !== false) {
    const { taskId } = await generationPhase(project.projectId, generating ? 'begin' : 'automatic');
    builds.set(project.projectId, taskId);
    return result({ ...project, taskId });
  }
  return result(project);
});
server.registerTool('set_scene_generation', {
  description: 'Begin a project-scoped generation session before building an existing scene. End it after verification, cancellation or failure. The desktop allows viewing while the generating client continues to edit.',
  inputSchema: z.strictObject({ projectId, active: z.boolean(), taskId: z.uuid().optional(),
    outcome: buildOutcome.optional(), reason: z.string().trim().max(500).optional() })
}, async ({ projectId, active, ...ending }) => {
  const state = await generationPhase(projectId, active ? 'begin' : 'end', ending);
  if (active) builds.set(projectId, state.taskId);
  else builds.delete(projectId);
  return result(state);
});
server.registerTool('report_scene_progress', {
  description: 'Report the current build step or ordered plan. Use the taskId from create_project or set_scene_generation and an increasing sequence starting at 1. When supplying steps send the whole plan with stable step IDs and pending, active or done states. A report does not edit the scene.',
  inputSchema: z.strictObject({ projectId, taskId: z.uuid(), progress: buildProgress })
}, async args => result(await request('/v1/scene/generation/progress', { ...args, owner: generationOwner })));
server.registerTool('open_project', { description: 'Bind this chat to a listed project without switching the PopAct window. The user opens a project from the project list or its tab. Do not call this to show a build, preview, or export, and do not call it again if the user is on another page.', inputSchema: z.strictObject({ projectId }) },
  async (args, extra) => {
    const chat = originatingChat(server.server.getClientVersion(), extra._meta?.threadId, process.env.STUDIO_MCP_AGENT);
    return result(await requestWindow(toolCaller('open_project', extra._meta?.threadId), { ...args, agentChat: chat }));
  });
server.registerTool('get_active_scene', {
  description: 'Read the displayed project, revision, object IDs, positions, sizes and colors. Read assetInstances for placed local GLBs. For saved legacy islands read island.objects, rotation (XYZ degrees), environment and selectedObjectId. For custom projects read modeling.objects and each part key, geometry, transform and selectedObjectId. Scene is null outside a project. Pass projectId to read your active build in the background.',
  inputSchema: z.strictObject({ projectId: projectId.optional() }), annotations: { readOnlyHint: true }
},
  async args => result(args.projectId ? await request('/v1/scene/project', args, undefined, builds.get(args.projectId)) : await request('/v1/scene')));
server.registerTool('select_object', {
  description: 'Select an object or studio light by ID, clear with null, use toggle to change a multi-selection, or materialPart to select a material on a model.',
  inputSchema: selectObject
}, async args => result(await request('/v1/selection', args)));
server.registerTool('set_view', {
  description: 'Request a camera view of the active project (e.g. back for the rear of the speaker). The viewport updates in the background. This does not edit the model.',
  inputSchema: setView
}, async (args, extra) => result(await requestWindow(toolCaller('set_view', extra._meta?.threadId), args)));
server.registerTool('preview_timeline', {
  description: 'Seek the timeline at timeMs, including blank space, or play within visible shots, animated object tracks or softbox position keys. Choose editor, shooting or dual. Shooting previews the camera and uses its pose for export_viewport while keeping the scene editor visible unless the user has expanded the preview. Use playing false for a still.',
  inputSchema: previewTimeline
}, async (args, extra) => result(await requestWindow(toolCaller('preview_timeline', extra._meta?.threadId), args)));
server.registerTool('export_timeline', {
  description: 'Start a local H.264 MP4 or MOV export of the saved timeline. During your build, this can render the project in the background. Export frames from startMs (inclusive) to endMs (exclusive). Choose a short-edge resolution of 480p, 720p or 1080p. The shooting aspect ratio is preserved. Defaults to visible shots and character clips at 1080p and 24 fps, using MOV on macOS and MP4 elsewhere. Poll get_video_export with the returned id until completed to obtain the video path.',
  inputSchema: exportTimeline
}, async args => result(await request('/v1/timeline/export', args, undefined, builds.get(args.projectId))));
server.registerTool('get_video_export', { description: 'Read video export progress, errors, the completed file path, and terminal timing statistics in milliseconds.',
  inputSchema: z.strictObject({ id: z.uuid() }), annotations: { readOnlyHint: true } },
  async args => result(await request('/v1/timeline/export/status', args)));
server.registerTool('cancel_video_export', { description: 'Cancel an in-progress video export by its id.',
  inputSchema: z.strictObject({ id: z.uuid() }) }, async args => result(await request('/v1/timeline/export/cancel', args)));
server.registerTool('export_scene_glb', {
  description: 'Export the active project as a self-contained GLB. Supply objectId to export only that model, or includeGround: false to omit the generated ground from a scene export. Returns the local .glb path and byte size.',
  inputSchema: exportGlb
}, async args => result(await request('/v1/scene/export-glb', args)));
server.registerTool('export_viewport', {
  description: 'Export a local PNG and return its path and dimensions. Supply cameraId or timeMs to render a saved shooting view in the background, even when the project is not displayed if you have an active build. Time is in milliseconds and defaults to zero. Omit both for the displayed viewport.',
  inputSchema: exportViewportStill
}, async args => result(await request('/v1/viewport/export', args, 120000, builds.get(args.projectId))));
server.registerTool('scene_run_python', {
  description: 'Run isolated Python for modeling in PopAct with no host filesystem or network. Import Scene, KeySpace or tools from scenegraph. Use scene_query and scene_create_batch for primitives in Z-up metres. Use scene_create_models(models, expected_revision=None) for complete models with resourceKey, name, position, rotation and parts. Models and part shapes use update_scene Y-up metres and XYZ Euler degrees. Parts may use any existing parametric geometry, or script-mesh with flat XYZ positions, triangle indices, optional UV pairs and RGBA bytes. For UV meshes, material.anisotropy={strength,rotation} sets brushed highlights. Material opacity is an alpha blend for glass-like overlays. Use Python functions and loops to build loft sections, mirrored assemblies and circular or path arrays. Scene queries report positions in Z-up metres. With the OpenCascade.js modeling runtime available, use Scene.create_cad_panel(resource_key, name, position, recipe) for a vertical plate with a through slot, through hole and front chamfer. position is Z-up metres; recipe uses millimetres with width, height, thickness, slot={left,right,bottom,top}, hole={x,y,radius}, chamfer, and optional additionalSlots and additionalHoles arrays. Move targets the primary hole. To change just the hole center on a saved panel, call Scene.move_cad_panel_hole(object_id, x, y=None) in millimetres, omitting y to preserve it. For general solid modeling use Scene().cad() in local Z-up millimetres. Supported constructors are rounded_rect(width, depth, radius), followed by extrude(height), box(min, max), and cylinder(radius, length, origin, axis). Solids support translate, cut, fuse, intersect, fillet and chamfer. Select edges on the current solid with edges(plane=("XY" or "XZ" or "YZ", fixed coordinate), expect=count, curve="line" or "circle" or None). Publish with cad.publish(shape, part_key, object_key=resource_key, name=name), or pass object_id with the existing part_key to rebuild an existing script-mesh part in place. Optional initial position uses scene Z-up metres. An example is bundled at runtime/examples/dji-upper-shell.py. Scene edits commit together after script and geometry success. Use update_scene for cameras and animation.',
  inputSchema: scenePython
}, async args => result(await request('/v1/scene/python', args, 30000, args.projectId && builds.get(args.projectId))));
server.registerTool('set_softboxes', {
  description: 'Replace the studio lighting rig. Types: area (default), disk, point, spot, sun, ies (built-in 14), mesh (meshBinding.objectId and mesh component index). Mesh emitters inherit model motion. Set animation tracks with {time,value} keys for linear RGB color, intensity, exposure, local XYZ rotation offsets in degrees, rectangle width/height or disk radius in metres. Analytic lights support positionKeys, follow (target object id and reference origin), and lookAt (target object id). Following adds the target displacement to the authored position at each sample. Read modeling.softboxes first and include every light and its objectId to keep. Key time is absolute timeline milliseconds.',
  inputSchema: updateScene.pick({ projectId: true, expectedRevision: true, requestId: true }).extend({
    softboxes: modeledScene.shape.softboxes.unwrap()
  })
}, async ({ softboxes, ...edit }, extra) => result(await retrySceneEdit(() =>
  requestWindow(toolCaller('set_softboxes', extra._meta?.threadId), { ...edit, environment: { softboxes } }, builds.get(edit.projectId)))));

const decalChange = updateScene.shape.changes.unwrap().element.shape.partDecal.unwrap();
server.registerTool('set_part_decal', {
  description: 'Add, reposition, replace or remove a PNG decal on the local +Z face of a native CAD panel or box. The opaque print layer is nonmetallic. Use transparent pixels over exposed metal so its highlights respond to the lights. Set center and size in local XY metres and rotation in degrees. Supply imagePath for a new or replacement image; omit it to keep the existing PNG. Pass decal: null to remove it. Use the IDs and revision from get_active_scene.',
  inputSchema: updateScene.pick({ projectId: true, expectedRevision: true, requestId: true }).extend({
    objectId: z.string().min(1),
    partKey: decalChange.shape.partKey,
    decal: decalChange.shape.decal.unwrap().omit({ png: true }).extend({
      imagePath: z.string().min(1).max(4096).optional()
    }).nullable()
  })
}, async ({ projectId, expectedRevision, requestId, objectId, partKey, decal }, extra) => {
  let patch;
  if (decal) {
    const { imagePath, ...placement } = decal;
    let png;
    if (imagePath) {
      const file = await open(resolve(imagePath), 'r');
      try {
        const info = await file.stat();
        if (!info.isFile() || info.size > maxDecalPngBytes) throw new Error('Select a PNG file up to 1 MiB.');
        const data = Buffer.alloc(maxDecalPngBytes + 1);
        const dataRead = await file.read({ buffer: data, length: data.length });
        if (dataRead.bytesRead !== info.size) throw new Error('The PNG changed while it was being read.');
        png = data.subarray(0, dataRead.bytesRead).toString('base64');
      } finally {
        await file.close();
      }
    }
    patch = { ...placement, ...(png && { png }) };
  }
  const edit = updateScene.parse({ projectId, expectedRevision, requestId,
    changes: [{ objectId, partDecal: { partKey, decal: patch ?? null } }] });
  const caller = toolCaller('update_scene', extra._meta?.threadId);
  return result(await retrySceneEdit(() => requestWindow(caller, edit, builds.get(projectId))));
});

server.registerTool('update_scene', {
  description: 'Edit the active project and save it locally. Use object IDs and revision from get_active_scene. Place a local GLB with addAssetInstances {localAssetId, generationTaskId?, instances: [{name, position, rotation?, scale?}]}. For first placement of a generated task, include its generationTaskId in a dedicated edit and submit all matching instances together. Scenes use PlayCanvas. Choose lighting studio or sky according to the requested setting. To model from a prompt in an empty project, submit addModels (one named model per complete object). Compose model parts in local Y-up coordinates. For timeline-driven particles, attach smokeEmitter {offset, wind} or particleField {kind, offset, size} to a model. Use parts: [] for a standalone effect. Edit the same fields through changes, using null to clear an effect. A part material takes roughness, metalness and optional wear in [0,1]. For neon, screens and indicators set material.emission {color,intensity}, with a hex colour and linear multiplier (0 is off, values above 1 are HDR). Use rounded-box {width,height,depth,cornerRadius,edgeRadius?} for enclosures and panels. Its pivot is centred, width/depth span local XZ and height is thickness along Y. Set edgeRadius separately for a thin lid with broad outline corners. Use counterbored-plate for a stepped top bore and cross-bored-shell for a centred side bore through both cylindrical walls. Both use a base-centred pivot and editable dimensions in metres. Use u-slot for a rectangular through-notch open at the front (+Z); slotDepth runs from the open edge to the closed end. Use torus {ringRadius,tubeRadius} for a smooth circular ring centred at the origin in local XZ. Rotate the part 90 degrees about X for an upright ring. For a freeform loop use tube with closed:true and at least three path knots {at,radius}, supplying the starting knot only once. Omit ridges for smooth tubing. Loft rings are bottom-to-top with corresponding XZ outlines. A blade path has points, width and optional leafletPairs. attachTo places a child at an earlier part tip. Models may define named actions with durationMs and channels of local part poses. Sequence them with cinematography.objects entries {id: objectId, keys: [], clips: [{id, actionId, startMs, durationMs}]}. Order clips by start time, without overlap. Animate any model, including props and scenery, with cinematography.objects tracks. Use {id: objectId, keys: [{time, position, rotation}]} for world-space model poses, or add part with the part key for local part poses. Use milliseconds for time, metres for position, and XYZ degrees for rotation. Author the setting in the same modeling pass, including when the brief names only the subject. Derive it from the text, reference images and existing scene. Submit terrain, architecture, vegetation or interior geometry as ordinary addModels with role surroundings for peripheral geometry. Subjects default to role subject. Set changes[].role to reclassify existing geometry. Set environment.ground {level,color} for continuous ground under the set, waterLevel for water height, hazeDensity for atmospheric depth, and hour/cloudCoverage for daylight and weather. Ground and water accept null to remove them. Set environment.underwater {color, attenuationDistance} for underwater scattering and attenuation in metres, or null to clear it. Give spot lights a positive volumetricScattering value to create beams in the medium. For large models, send the first batch in addModels and subsequent batches of up to 128 new parts via changes[].appendParts on its returned objectId. To reshape an existing object use changes[].replaceParts with complete replacements by part key, preserving its transform. Use removeParts with an array of obsolete part keys in the same change. Reattach surviving children with replaceParts. Deleting a part also removes its pose and animation channels and its timeline track. For a saved legacy island, addObjects accepts beach-chair (front faces -Z); use the first chair as a placement reference. Change position or rotation in degrees, or environment.hour (0-24) and cloudCoverage (0-1). For “this object” use selectedObjectId as expectedSelectedObjectId and change that object by ID. Use shotChanges for partial updates keyed by existing shot ID. Use cinematography to replace the camera list and ordered shots together. For new camera sequences provide cameraPlans alongside independent keyframe shots with empty keys to run the built-in PopAct camera template planner. Camera views use orbit target, distance, yaw and pitch in degrees. Shot startMs and durationMs are milliseconds. Omit startMs for consecutive shots. Shots can overlap on different cameras. The first active camera in the list wins. Keyframe at values are fractions from 0 to 1. Optional shot.view sets a shot origin. framingKeys animate distance or vertical fov independently. Create shots with motion keyframes. For a fixed shot use one key {at: 0, view}. For a moving shot supply two or more timed views. Preserve existing legacy shots when replacing a timeline. Give each batch a unique requestId and reuse it only to retry the same batch.',
  inputSchema: updateScene
}, async (args, extra) => {
  const caller = toolCaller('update_scene', extra._meta?.threadId);
  const buildId = builds.get(args.projectId);
  return result(await retrySceneEdit(() => requestWindow(caller, args, buildId)));
});

process.stdin.once('end', () => { void server.close(); });
server.connect(transport).catch(error => { console.error(error); process.exitCode = 1; });
