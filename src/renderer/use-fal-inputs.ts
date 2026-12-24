import { useEffect, useState } from 'react';
import type { ModelInputs } from '../shared/model-inputs';

// Fetch the selected endpoints independently of the paginated picker. Only public model IDs
// are needed. Keep successful results across provider switches and coalesce concurrent lookups.
const recent = new Map<string, { expires: number; result: Promise<ModelInputs> }>();

function lookup(kind: '3d' | 'image' | 'video', ids: string[]) {
  const key = JSON.stringify([kind, ids]);
  const cached = recent.get(key);
  if (cached && cached.expires > Date.now()) return cached.result;
  if (recent.size >= 32) recent.clear();
  const result = window.studio.listFalModelInputs(kind, ids).catch(() => {
    recent.delete(key);
    return {};
  });
  recent.set(key, { result, expires: Date.now() + 300_000 });
  return result;
}

export function useFalInputs(kind: '3d' | 'image' | 'video', models: string[]) {
  const [inputs, setInputs] = useState<ModelInputs>({});
  const selected = models.join('\n');
  useEffect(() => {
    if (!selected) return;
    const ids = selected.split('\n');
    let live = true;
    async function load() {
      for (let offset = 0; live && offset < ids.length; offset += 10) {
        const batch = await lookup(kind, ids.slice(offset, offset + 10));
        if (live) setInputs(current => ({ ...current, ...batch }));
      }
    }
    void load();
    return () => { live = false; };
  }, [kind, selected]);
  return inputs;
}
