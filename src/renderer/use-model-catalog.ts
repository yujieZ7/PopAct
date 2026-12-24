import { useEffect, useRef, useState } from 'react';
import type { ConfigurableGenerationProvider, GatewayModel } from '../shared/generation-profiles';
import type { MediaKind, MediaProvider } from '../shared/media-generation';
import type { Message } from './i18n/locale';

type Source = { kind: '3d'; provider: ConfigurableGenerationProvider; profileId: string }
  | { kind: MediaKind; provider: MediaProvider; profileId?: never };
type Request = { key?: string; cursor?: string };
type Page = { models: GatewayModel[]; nextCursor: string | null };

async function fetchPage(source: Source, request: Request): Promise<Page> {
  if (source.kind === '3d') {
    const models = await window.studio.listNativeGenerationModels(source.provider, source.profileId, request.key);
    return { models, nextCursor: null };
  }
  const page = await window.studio.listMediaModels(source.kind, source.provider, request.key, request.cursor);
  return { models: page.models.map(id => ({ id, inputs: page.modelInputs?.[id] })), nextCursor: page.nextCursor };
}

// The editor remounts this hook per profile. Only Ark uses credentials to list models.
// A replacement key is never submitted while typing.
export function useModelCatalog(source: Source, hasKey: boolean, apiKey = '') {
  const { kind, provider, profileId } = source;
  const ark = provider === '火山方舟';
  const draftKey = ark ? apiKey.trim() || undefined : undefined;
  const needsKey = ark && !hasKey && !draftKey;
  const [request, setRequest] = useState<Request | null>(provider === 'Fal.ai' || needsKey || draftKey ? null : {});
  const [catalog, setCatalog] = useState<GatewayModel[]>([]);
  const cursors = useRef(new Set<string>());
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [error, setError] = useState<Message | null>(null);
  const [loading, setLoading] = useState(!!request);
  const pendingKey = draftKey !== request?.key;
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (pendingKey && request) {
      setRequest(null);
      setCatalog([]);
      setNextCursor(null);
      setError(null);
      setLoading(false);
      return;
    }
    if (!request || needsKey) return;
    let live = true;
    const target: Source = kind === '3d' ? { kind, provider, profileId } : { kind, provider };
    fetchPage(target, request).then(page => {
      if (!live) return;
      if (!request.cursor) cursors.current.clear();
      if (page.nextCursor && cursors.current.has(page.nextCursor)) {
        setError('api.incompleteModels');
        return;
      }
      if (page.nextCursor) cursors.current.add(page.nextCursor);
      setCatalog(previous => request.cursor ? [...previous, ...page.models] : page.models);
      setNextCursor(page.nextCursor);
    }).catch(failure => {
      if (!live) return;
      setError(request.cursor ? 'api.incompleteModels'
        : String(failure).includes('API_KEY_REQUIRED') ? 'api.requireKey' : 'api.modelListFailed');
    }).finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [kind, provider, profileId, request, needsKey, pendingKey]);

  function requestPage(cursor?: string) {
    if (needsKey) return;
    setLoading(true);
    setError(null);
    setRequest({ key: draftKey, cursor });
  }
  function openPicker() {
    if (!request || pendingKey || error) requestPage();
    setOpen(true);
  }
  const close = () => setOpen(false);
  return {
    open, openPicker, close, pendingKey: !!draftKey && pendingKey, usingDraftKey: !!draftKey,
    picker: {
      catalog: needsKey || pendingKey ? [] : catalog, needsKey, loading: !needsKey && loading,
      error: needsKey ? null : error, onClose: close,
      refresh: needsKey ? undefined : () => requestPage(error ? request?.cursor : undefined),
      loadMore: nextCursor && !needsKey && !pendingKey ? () => requestPage(nextCursor) : undefined
    }
  };
}
