import type { SkillGeneration } from './skills';
import hosts from './deployment-hosts.json';
import { z } from 'zod';

const modelImageStorageHosts: readonly string[] = hosts.modelImageStorageHosts ?? [];

export const imageRecipe = z.discriminatedUnion('provider', [
  z.strictObject({ provider: z.literal('tripo'), enablePbr: z.literal(true), textureQuality: z.literal('detailed'), geometryQuality: z.literal('detailed') }),
  z.strictObject({ provider: z.literal('meshy'), enablePbr: z.literal(true), textureModel: z.literal('meshy-7') })
]);
export type ImageRecipe = z.infer<typeof imageRecipe>;

export class ModelGenerationError extends Error {
  constructor(readonly code: string, message: string,
    readonly details?: { amount?: number; availableCredit?: number; taskId?: string; requestId?: string; requote?: boolean }) { super(message); }
}

export const maxModelImageBytes = 20_000_000;

export async function waitForGeneration<T>(operation: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return operation;
  let abort: (() => void) | undefined;
  const cancelled = new Promise<never>((_, reject) => {
    abort = () => reject(signal.reason);
    if (signal.aborted) abort();
    else signal.addEventListener('abort', abort, { once: true });
  });
  try {
    return await Promise.race([operation, cancelled]);
  } finally {
    if (abort) signal.removeEventListener('abort', abort);
  }
}

export const modelBusId = z.string().regex(/^[1-9][0-9]{0,18}$/);
export const imageProviders = ['tripo', 'meshy', 'fal', 'ark'] as const;
export type ModelImageAttachment = { mime: 'image/png' | 'image/jpeg' | 'image/webp'; data: string; name: string };
// A reference link is forwarded to the provider and may contain a short-lived signature.
export const modelImageLink = z.strictObject({
  name: z.string().trim().min(1).max(100).regex(/^[^/\\\u0000-\u001f]+$/u),
  url: z.string().max(8192).refine(raw => {
    try {
      const u = new URL(raw);
      const host = u.hostname;
      const storage = host === 'litter.catbox.moe' || (host === 'tmpfiles.org' && u.pathname.startsWith('/dl/')) ||
        /(?:^|\.)cos\.[a-z0-9-]+\.myqcloud\.com$/.test(host) ||
        /(?:^|\.)oss-[a-z0-9-]+\.aliyuncs\.com$/.test(host) ||
        /(?:^|\.)s3(?:[.-][a-z0-9-]+)?\.amazonaws\.com$/.test(host) ||
        modelImageStorageHosts.includes(host);
      return storage && u.protocol === 'https:' && !u.port && !u.username && !u.password && !u.hash;
    } catch { return false; }
  }, 'Expected an HTTPS image link on a supported storage host.')
});

export type ModelQuoteInput =
  | { mode: 'text'; prompt: string }
  | { mode: 'image'; imageRef?: string; imageLink?: z.infer<typeof modelImageLink>; imageAttachment?: ModelImageAttachment;
      imageRecipe?: ImageRecipe; expectedProvider?: typeof imageProviders[number] };
export interface QuoteRouting {
  target?: NonNullable<SkillGeneration['prefer']> & { profileId?: string };
  skill?: SkillGeneration;
  maxCredits?: number;
}
export type ModelGenerateInput = { quoteId: string; requestId: string; targetProjectId?: string };
export type ModelStartOptions = Omit<ModelGenerateInput, 'quoteId'> & Omit<QuoteRouting, 'skill'> & {
  skill?: { name: string; source?: 'local' };
};
export type ModelStartResult = { status: 'quoted'; quote: ModelGenerationQuote } | { status: 'submitted'; task: ModelGenerationTask };
export type ModelPlacement = { taskId: string; localAssetId: string; projectId: string };
export interface ModelAsset { localAssetId: string; name: string; type: 'glb' }
export interface ModelApiOption {
  default?: boolean;
  profileId?: string;
  name: string;
  provider: string;
  model: string;
  modes: ModelQuoteInput['mode'][];
  billing: 'provider';
}

type ModelGenerationOrigin =
  { source: 'custom'; provider: string; route: 'native' | 'responses'; model: string; billing: 'provider' };

export type ModelGenerationQuote = ModelGenerationOrigin & {
  quoteId: string;
  profileId?: string;
  profileName?: string;
  stages?: ['preview', 'refine'];
  mode: 'text' | 'image';
  expiresAt: number;
  /** Null when the provider has not quoted an amount. */
  amount: number | null;
  availableCredit: number | null;
  imageRef?: string;
};

export type ModelGenerationTask = ModelGenerationOrigin & {
  profileId?: string;
  profileName?: string;
  taskId?: string;
  /** Lux3D AGS generation task number, preserved as decimal text. */
  busId?: string;
  requestId: string;
  generationState: string;
  settlementState?: string;
  deliveryState?: string;
  localState: 'PENDING' | 'STORED' | 'RETRY' | 'EXPIRED' | 'FAILED';
  pollAfterMs?: number;
  progress?: number;
  localAssetId?: string;
  targetProjectId?: string;
  reason?: string;
  downloadIssue?: { check: string; host?: string };
};

export interface ModelGenerationProvider {
  quote(input: ModelQuoteInput, routing?: QuoteRouting, signal?: AbortSignal): Promise<ModelGenerationQuote>;
  generate(input: ModelGenerateInput): Promise<ModelGenerationTask>;
  get(input: { taskId: string; refreshFailure?: boolean }): Promise<ModelGenerationTask>;
  retryDownload?(input: { taskId: string }): Promise<ModelGenerationTask>;
  bindPlacement(input: ModelPlacement): Promise<void>;
}

export interface ModelGenerationRuntime extends ModelGenerationProvider {
  listApis(): Promise<ModelApiOption[]>;
  start(input: ModelQuoteInput, options: ModelStartOptions, readSkill: () => Promise<SkillGeneration | undefined>,
    signal?: AbortSignal): Promise<ModelStartResult>;
  retryDownload(input: { taskId: string }): Promise<ModelGenerationTask>;
  listAssets(): Promise<ModelAsset[]>;
}
