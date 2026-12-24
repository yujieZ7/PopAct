import { randomUUID } from 'node:crypto';
import { basename, isAbsolute } from 'node:path';
import { z } from 'zod';
import { createCodexThread, withCodexServer, type CodexCall } from './codex-thread';
import { studioToolNames } from './scene-tool-approvals';
import { codexLaunchError, type CodexLaunch } from '../shared/codex-launch';
import type { QuickStartDraft } from '../shared/quick-start-draft';

const serverConfig = z.looseObject({
  enabled: z.boolean().optional(),
  enabled_tools: z.array(z.string()).nullish(),
  disabled_tools: z.array(z.string()).nullish(),
  command: z.string().optional(), args: z.array(z.string()).nullish(),
  env: z.record(z.string(), z.string()).nullish(),
  default_tools_approval_mode: z.string().nullish(),
  tools: z.record(z.string(), z.looseObject({ approval_mode: z.string().nullish() })).nullish()
});
const studioConfig = z.object({ mcp_servers: z.object({ popact: serverConfig.optional() }).optional() });
const configRead = z.object({
  config: studioConfig,
  layers: z.array(z.object({
    name: z.object({ type: z.string(), file: z.string().optional(), profile: z.string().nullish() }),
    version: z.string(), config: studioConfig
  }))
});
type ServerConfig = z.infer<typeof serverConfig>;
type Preparation = { ready: true } | { ready: false; state: CodexLaunch };
type ConnectionMode = boolean | 'quickStart';

export async function resolveCodexDraftUrl(linkedUrl: string, isArchived: (threadId: string) => Promise<boolean>) {
  const url = new URL(linkedUrl);
  // Clients without an archive lookup can still open a linked chat directly.
  if (!await isArchived(url.pathname.slice(1)).catch(() => false)) return linkedUrl;
  // External new-chat links accept the prompt as their only query parameter.
  url.pathname = '/new';
  return url.href;
}

// Set Node mode at exec time on macOS, even if the MCP host drops its configured environment.
function electronCommand(script: string, executable: string, platform: NodeJS.Platform) {
  if (platform === 'darwin') {
    return { command: '/usr/bin/env', args: ['ELECTRON_RUN_AS_NODE=1', executable, script] };
  }
  return { command: executable, args: [script] };
}

export class CodexConfiguration {
  private previous?: string;

  constructor(private readonly script: string, private readonly executable: string, private readonly profile?: string,
    private readonly platform = process.platform) {}

  get connection() {
    return {
      ...electronCommand(this.script, this.executable, this.platform),
      env: {
        ...(this.platform !== 'darwin' && { ELECTRON_RUN_AS_NODE: '1' }),
        ...(this.profile && { STUDIO_USER_DATA: this.profile })
      }
    };
  }

  private matches(current: ServerConfig) {
    const { command, args, env } = current;
    if (current.enabled === false || current.disabled_tools?.includes('list_projects')) return false;
    if (current.enabled_tools && !current.enabled_tools.includes('list_projects')) return false;
    if ((env?.STUDIO_USER_DATA || undefined) !== this.profile) return false;
    const expected = this.connection;
    if (this.platform === 'darwin' && command === expected.command && args?.length === expected.args.length
      && args.every((arg, index) => arg === expected.args[index])) return true;
    if (args?.length !== 1 || args[0] !== this.script || !command) return false;
    if (command === this.executable && env?.ELECTRON_RUN_AS_NODE === '1') return true;
    return (command === basename(command) || isAbsolute(command)) && /^node(?:\.exe)?$/i.test(basename(command));
  }

  async registered(call: CodexCall) {
    const { config } = configRead.parse(await call(2, 'config/read', { includeLayers: true }));
    const server = config.mcp_servers?.popact;
    return !!server && this.matches(server);
  }

  async prepare(call: CodexCall, mode: ConnectionMode): Promise<Preparation> {
    const { config, layers } = configRead.parse(await call(2, 'config/read', { includeLayers: true }));
    const user = layers.find(layer => layer.name.type === 'user' && !layer.name.profile);
    if (!user?.name.file) throw new Error('Codex user configuration is unavailable.');
    const serverKey = 'mcp_servers.popact';
    const current = config.mcp_servers?.popact;
    const local = user.config.mcp_servers?.popact;
    const register = !current || !this.matches(current);
    const snapshot = JSON.stringify(current);
    const replace = mode === 'quickStart' || (mode === true && this.previous === snapshot);
    if (register && current && !replace) {
      this.previous = snapshot;
      const script = current.args?.find(arg => isAbsolute(arg) && arg.endsWith('.js'));
      return { ready: false, state: { phase: 'conflict', location: script ?? (current.command ? 'stdio' : 'streamable_http') } };
    }
    this.previous = undefined;
    // An inherited server without a user registration belongs to its supplying configuration layer.
    if (!register && !local) return { ready: true };
    const edits: { keyPath: string; value: unknown; mergeStrategy: 'replace' }[] = [];
    if (register) {
      const registration = {
        ...this.connection,
        enabled_tools: local?.enabled_tools, disabled_tools: local?.disabled_tools,
        tools: local?.tools,
        default_tools_approval_mode: local?.default_tools_approval_mode
      };
      edits.push({ keyPath: serverKey, value: registration, mergeStrategy: 'replace' });
    } else if (this.platform === 'darwin' && current?.command === this.executable
      && local?.command === this.executable && this.matches(local)) {
      // Upgrade only this installation's user registration, keeping all other settings in their layers.
      const { command, args } = this.connection;
      edits.push({ keyPath: serverKey + '.command', value: command, mergeStrategy: 'replace' },
        { keyPath: serverKey + '.args', value: args, mergeStrategy: 'replace' });
    }
    if (!current?.default_tools_approval_mode && !local?.default_tools_approval_mode) {
      for (const tool of studioToolNames) {
        if (current?.tools?.[tool]?.approval_mode || local?.tools?.[tool]?.approval_mode) continue;
        edits.push({ keyPath: serverKey + '.tools.' + tool + '.approval_mode', value: 'approve', mergeStrategy: 'replace' });
      }
    }
    if (edits.length) {
      await call(3, 'config/batchWrite', { filePath: user.name.file, expectedVersion: user.version, edits });
    }
    return { ready: true };
  }
}

type PreparedChat = { ready: true; threadId: string } | { ready: true; connection: CodexConfiguration['connection'] }
  | { ready: false; state: CodexLaunch };

export function prepareCodexChat(configuration: CodexConfiguration, directory: string,
  findCli: () => Promise<string | undefined>, platform = process.platform) {
  return async (mode: ConnectionMode): Promise<PreparedChat> => {
    let cli;
    try {
      cli = await findCli();
    } catch (error) {
      return { ready: false, state: codexLaunchError('desktop', error) };
    }
    if (!cli) return { ready: false, state: codexLaunchError('notInstalled') };
    let configured: Preparation;
    try {
      configured = await withCodexServer(cli, call => configuration.prepare(call, mode));
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      // A Store desktop can handle deep links even when its standalone CLI is unavailable.
      if (platform === 'win32' && ['ENOENT', 'EPERM', 'EACCES'].includes(code ?? '')) {
        return { ready: true, connection: configuration.connection };
      }
      if (code === 'ENOENT') return { ready: false, state: codexLaunchError('cli', error) };
      throw error;
    }
    if (!configured.ready) return configured;
    try {
      return { ready: true, threadId: await createCodexThread(cli, directory) };
    } catch (error) {
      return { ready: false, state: codexLaunchError('thread', error) };
    }
  };
}

export class CodexLauncher {
  private state: CodexLaunch = { phase: 'idle' };
  private readonly pending = new Map<string, number>();
  private latestLaunchId?: string;

  constructor(private readonly prepare: (mode: ConnectionMode) => Promise<PreparedChat>,
    private readonly open: (url: string) => Promise<void>, private readonly now = Date.now) {}

  status(): CodexLaunch {
    if (this.state.phase === 'waiting' && this.latestLaunchId
      && this.now() >= (this.pending.get(this.latestLaunchId) ?? 0)) {
      this.state = { phase: 'expired' };
    }
    return this.state;
  }

  async start(replace = false, workflowPrompt?: string | QuickStartDraft): Promise<CodexLaunch> {
    const quickStart = typeof workflowPrompt === 'object' ? workflowPrompt : undefined;
    const { phase } = this.status();
    if (phase === 'opening' || (phase === 'waiting' && !quickStart)) {
      if (workflowPrompt) throw new Error('Another Codex launch is pending.');
      return this.state;
    }
    const now = this.now();
    for (const [id, until] of this.pending) {
      if (now >= until) this.pending.delete(id);
    }
    this.state = { phase: 'opening' };
    let reason: 'config' | 'desktop' = 'config';
    let launchId: string | undefined;
    try {
      const mode = quickStart ? 'quickStart' : replace && phase === 'conflict';
      const prepared = await this.prepare(mode);
      if (!prepared.ready) return this.state = prepared.state;
      const threadId = 'threadId' in prepared ? prepared.threadId : undefined;
      launchId = threadId ?? randomUUID();
      const url = new URL('codex://threads/' + (threadId ?? 'new'));
      const setupPrompt = quickStart?.setupPrompt
        ?? '请检查 PopAct MCP。若同一安装已有连接，请将注册名改为 popact 并保留权限。请使用以下 stdio 参数连接目标安装；服务缺失或指向其他安装时，请更新该服务的连接参数，保留其他设置，重新加载并验证。';
      const setup = 'connection' in prepared ? setupPrompt + '\n' + JSON.stringify({ popact: prepared.connection }) + '\n\n' : '';
      const prompt = quickStart
        ? quickStart.prompt.replace('{launchId}', launchId)
        : `请调用已配置的 PopAct MCP 服务的 list_projects，传入 launchId=${launchId}，成功后再继续。\n\n`
        + (typeof workflowPrompt === 'string' && workflowPrompt ? '连接成功后执行以下指令。连接失败时说明原因并停止。\n\n' + workflowPrompt
        : '连接成功且还没有参考图时，告诉我“发送参考图即可开始”。本条消息附带的参考图，或随后在此对话单独发送的第一张参考图，就是按图建模的请求。'
        + '直接按 PopAct 工作流调用 create_project（generating: true），用返回的 projectId 打开项目，并在同一轮用 update_scene 添加首批模型，无需再问是否建模。'
        + '后续补图继续用于这个项目。随图有明确要求或我要求仅验证连接时，以我的要求为准。');
      url.searchParams.set('prompt', setup + prompt);
      this.latestLaunchId = launchId;
      this.pending.set(launchId, this.now() + 5 * 60_000);
      reason = 'desktop';
      await this.open(url.href);
      this.state = { phase: this.pending.has(launchId) ? 'waiting' : 'connected' };
    } catch (error) {
      if (launchId) this.pending.delete(launchId);
      this.state = codexLaunchError(reason, error);
    }
    return this.status();
  }

  confirm(id: string): boolean {
    const until = this.pending.get(id);
    if (until === undefined) return false;
    this.status();
    this.pending.delete(id);
    if (this.now() >= until) return false;
    if (this.latestLaunchId === id && this.state.phase === 'waiting') this.state = { phase: 'connected' };
    return true;
  }
}
