import { mkdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { writeAtomicText } from '../runtime/project-library';
import { importProjectPackage } from '../runtime/project-package';

const examples = ['game-controller', 'retro-radio'];

async function exists(path: string) {
  try {
    await stat(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

export async function installExampleProjects(directory: string, locale = 'en') {
  // This is part of the initial editable name. Never reapply it to an existing project.
  const labels: Record<string, string> = { zh: '示例项目', en: 'Sample', es: 'Ejemplo', ja: 'サンプル', ko: '예제' };
  const label = labels[locale.split('-')[0]] ?? labels.en;
  const receipts = join(directory, '.built-in-examples');
  await mkdir(receipts, { recursive: true });
  for (const example of examples) {
    const projectId = 'popact-example-' + example;
    const receipt = join(receipts, projectId);
    try {
      if (await exists(receipt)) continue;
      // The fixed ID covers a restart between saving the project and saving the receipt.
      if (!(await exists(join(directory, projectId + '.json')))) {
        const source = join(__dirname, 'example-projects', example + '.o3studio');
        await importProjectPackage(source, directory, projectId, label + ' · ');
      }
      await writeAtomicText(receipt, '');
    } catch (error) {
      console.warn('[ExampleProjects] Could not install example', { projectId, error });
    }
  }
}
