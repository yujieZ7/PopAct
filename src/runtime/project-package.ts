import { randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { rename, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { readZipEntry } from '../shared/zip-entry';
import { openPromise, type Entry } from 'yauzl';
import { ZipFile } from 'yazl';
import { maxProjectNameLength, type StudioProject } from '../shared/project';
import { parseProject } from './project';
import { assignEditorIds, saveProject } from './project-library';
import { readProjectGlb, removeProjectGlbs, storeProjectGlb } from './project-resources';
import { validateDecalPng } from './decal-image';
import { encodeScene } from './scene-file';

const sceneEntry = 'project.json';
const maxSceneBytes = 128 * 1024 ** 2;
const maxResources = 16384;
const maxExpandedBytes = 16 * 1024 ** 3;

function modelEntry(id: string) { return sceneEntry + '.assets/' + id + '.glb'; }

function checkPackageSize(sceneBytes: number, resources: StudioProject['assetResources'] = []) {
  if (sceneBytes > maxSceneBytes || resources.length > maxResources ||
      resources.reduce((total, resource) => total + resource.byteLength, sceneBytes) > maxExpandedBytes)
    throw new Error('Project package exceeds the supported size.');
}

export async function writeProjectPackage(project: StudioProject, projectFile: string, destination: string) {
  const archive = new ZipFile();
  const json = Buffer.from(JSON.stringify(encodeScene(project)));
  checkPackageSize(json.length, project.assetResources);
  archive.addBuffer(json, sceneEntry);

  // Keep the native sidecar layout. Each content-addressed model is read and verified once.
  for (const resource of project.assetResources ?? []) {
    archive.addReadStreamLazy(modelEntry(resource.resourceId),
      { size: resource.byteLength, compress: false }, ready => {
        void readProjectGlb(projectFile, resource).then(bytes => ready(null, Readable.from(bytes)),
          error => archive.emit('error', error));
      });
  }

  const temporary = join(dirname(destination), '.studio-project-' + randomUUID() + '.tmp');
  const output = createWriteStream(temporary, { flags: 'wx', mode: 0o600 });
  archive.on('error', (error: Error) => output.destroy(error));
  try {
    const written = pipeline(archive.outputStream, output);
    archive.end();
    await written;
    await rename(temporary, destination);
  } finally {
    await rm(temporary, { force: true });
  }
}

export async function importProjectPackage(
  source: string, directory: string, projectId: string = randomUUID(), namePrefix = ''
) {
  const zip = await openPromise(source, { autoClose: false, strictFileNames: true });
  const path = join(directory, projectId + '.json');
  try {
    if (zip.entryCount > maxResources + 1) throw new Error('Too many project entries.');
    const entries = new Map<string, Entry>();
    for await (const entry of zip.eachEntry()) {
      const fileType = entry.externalFileAttributes >>> 28;
      if (entries.has(entry.fileName) || entry.isEncrypted() || (fileType && fileType !== 8) ||
          (entry.fileName !== sceneEntry && !/^project\.json\.assets\/[a-f0-9]{64}\.glb$/.test(entry.fileName)))
        throw new Error('Unexpected project package entry.');
      entries.set(entry.fileName, entry);
    }
    const document = entries.get(sceneEntry);
    if (!document || document.uncompressedSize > maxSceneBytes) throw new Error('Missing or oversized project document.');
    const scene = parseProject((await readZipEntry(zip, document)).toString('utf8'), source);
    const resources = scene.assetResources ?? [];
    checkPackageSize(document.uncompressedSize, resources);
    const decalPngs = new Set<string>();
    for (const object of scene.modeling?.objects ?? []) {
      for (const part of object.parts) if (part.decal) decalPngs.add(part.decal.png);
    }
    for (const png of decalPngs) await validateDecalPng(png);
    if (entries.size !== resources.length + 1) throw new Error('Project resource list does not match the package.');
    for (const resource of resources) {
      const entry = entries.get(modelEntry(resource.resourceId));
      if (!entry || entry.uncompressedSize !== resource.byteLength) throw new Error('Missing or damaged project model.');
      const inspected = await storeProjectGlb(path, await readZipEntry(zip, entry));
      if (inspected.resourceId !== resource.resourceId) throw new Error('Project model checksum mismatch.');
    }
    // Start a new local document. Only scene fields and their internal IDs travel with it.
    const { boxes, modeling, island, savedViews, cinematography, assetResources, assetInstances } = scene;
    const name = namePrefix + scene.name;
    if (namePrefix && name.length > maxProjectNameLength) throw new Error('Project name is too long.');
    const project: StudioProject = { schemaVersion: 1, projectId, revision: 0, name, boxes, modeling, island,
      savedViews, cinematography, projectAspect: scene.projectAspect, assetResources, assetInstances };
    assignEditorIds(project);
    return { project, path, file: await saveProject(path, project) };
  } catch (error) {
    await Promise.all([rm(path, { force: true }), removeProjectGlbs(path)]);
    throw error;
  } finally {
    zip.close();
  }
}
