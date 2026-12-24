import { startMediaRequest } from '../shared/media-generation';
import { StudioError } from './workspace-edit';
import { isAbsolute } from 'node:path';
import { z } from 'zod';
import { exportModelAsset, exportViewport, projectId } from './edit';
import { buildOutcome } from '../shared/scene-build';
import { skillName } from '../shared/skills';

const empty = z.strictObject({});
const project = z.strictObject({ projectId });
const file = z.string().min(1).max(4096).refine(isAbsolute, 'Use an absolute local path.');
const revision = z.number().int().nonnegative();

function tool<S extends z.ZodObject>(inputSchema: S, description: string, readOnly = false) {
  return { inputSchema, description, annotations: { readOnlyHint: readOnly } };
}

export const workbenchTools = {
  list_media_generation_apis: tool(empty, 'List enabled image and video APIs. The default model of each kind is marked default=true.', true),
  start_media_generation: tool(startMediaRequest, 'Generate an image or video from a text prompt using the saved default. Omit provider and model unless explicitly requested or confirmed by the user. If unavailable or incompatible, ask before switching. Pass the exact provider and model from list_media_generation_apis for an agreed override. The provider bills the configured API key. Reuse requestId on retries.'),
  get_media_generation: tool(z.strictObject({ requestId: z.uuid() }), 'Check a media generation and download its completed output.'),
  get_popact_status: tool(empty, 'Read desktop readiness and aggregate agent session counts without launching or focusing PopAct.', true),
  restore_project: tool(project.extend({ expectedRevision: revision, direction: z.enum(['undo', 'redo']) }), 'Undo or redo one entry in the active project history at the supplied revision.'),
  list_build_tasks: tool(z.strictObject({ projectId: projectId.optional(), status: z.union([z.literal('active'), buildOutcome]).optional() }), 'List scene build tasks, progress and outcomes, optionally by project and status.', true),
  import_project_file: tool(z.strictObject({ path: file }), 'Import a local .o3studio package into the library and open its new project.'),
  export_project_file: tool(exportViewport, 'Save an editable .o3studio project package to a new file in PopAct exports. Returns the path.'),
  simplify_model: tool(z.strictObject({
    source: z.discriminatedUnion('kind', [
      z.strictObject({ kind: z.literal('library'), localAssetId: z.string().regex(/^[a-zA-Z0-9_-]{1,160}$/) }),
      exportModelAsset.extend({ kind: z.literal('project') })
    ]),
    name: z.string().trim().min(1).max(100).optional(),
    ratio: z.number().gt(0).lt(1).default(0.55).describe('Target fraction of triangles to keep in each eligible primitive.'),
    maxError: z.number().gt(0).lte(1).default(0.001).describe('Maximum relative simplification error. The result may retain more triangles than requested.'),
    materialName: z.string().min(1).max(256).optional().describe('Only simplify primitives with this exact glTF material name.')
  }), 'Create a separate local GLB model from a library asset or active project object. Simplifies eligible static triangle primitives and reports stored triangle counts. The original asset and scene are preserved. Returns a placeable localAssetId only if triangles were removed.'),
  duplicate_project: tool(project.extend({ suffix: z.string().trim().min(1).max(40) }), 'Duplicate the active project and open the copy.'),
  delete_project: tool(project.extend({ expectedRevision: revision }), 'Delete the specified local project at the supplied revision.'),
  get_editor_state: tool(empty, 'Read the live editor playhead, layout, playback and selected cameras, shots, objects and material. Returns null outside a project.', true),
  select_camera: tool(project.extend({ cameraId: z.string().min(1), timelineSelectionId: z.string().min(1).optional() }), 'Select a camera in the active editor.'),
  import_camera_path: tool(project.extend({ expectedRevision: revision, requestId: z.string().min(1).max(128), path: file }), 'Append a local PopAct camera trajectory JSON as a camera and a shot at the end of the active timeline.'),
  export_blender_project: tool(exportViewport, 'Export an editable .blend project using a local installation of Blender 4.4 or later. Poll get_blender_export for the output path.'),
  get_blender_export: tool(project, 'Read the active .blend export and last receipt for the project.', true),
  cancel_blender_export: tool(z.strictObject({ jobId: z.uuid() }), 'Cancel the specified active .blend export.'),
  list_3d_generations: tool(z.strictObject({ projectId: projectId.optional() }), 'List model generation history, including completed downloads and IDs for get_3d_generation.', true),
  list_project_outputs: tool(project, 'List saved frames and gallery videos for a project.', true),
  set_skill_enabled: tool(z.strictObject({ name: skillName, source: z.literal('local'), enabled: z.boolean() }), 'Enable or disable an installed PopAct skill by source and name.'),
  install_skill: tool(z.strictObject({ path: file }), 'Install or update a local PopAct skill from its directory containing SKILL.md.'),
  remove_skill: tool(z.strictObject({ name: skillName }), 'Remove an installed local PopAct skill.')
};

export type WorkbenchTool = keyof typeof workbenchTools;
export type WorkbenchHandlers = {
  [K in WorkbenchTool]: (input: z.output<(typeof workbenchTools)[K]['inputSchema']>, buildId?: string) => unknown;
};

export async function runWorkbenchTool<K extends WorkbenchTool>(handlers: Partial<WorkbenchHandlers>, name: K, raw: unknown, buildId?: string) {
  const handler = handlers[name];
  if (!handler) throw new StudioError('unavailable', 'The desktop service for ' + name + ' is unavailable.');
  const schema = workbenchTools[name].inputSchema;
  try {
    return await handler(schema.parse(raw) as z.output<(typeof workbenchTools)[K]['inputSchema']>, buildId);
  } catch (error) {
    if (error instanceof Error && /^[A-Z][A-Z0-9_]{2,70}$/.test(error.message))
      throw new StudioError(error.message.toLowerCase(), error.message);
    throw error;
  }
}
