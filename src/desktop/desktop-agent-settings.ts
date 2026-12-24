import { createHash, randomUUID } from 'node:crypto';
import { link, mkdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { applyEdits, modify, parse, type ParseError } from 'jsonc-parser';
import { z } from 'zod';
import { isDeepStrictEqual } from 'node:util';
import type { CodexConfiguration } from './codex-launch';
import { studioToolNames } from './scene-tool-approvals';
import type { DesktopAgent } from '../shared/project';

const profiles = {
  'Claude Code': { id: 'claude', variable: 'CLAUDE_CONFIG_DIR', folder: '.claude' },
  WorkBuddy: { id: 'workbuddy', variable: 'WORKBUDDY_CONFIG_DIR', folder: '.workbuddy' }
} as const;
const rules = z.array(z.string()).optional();
const settingsSchema = z.object({
  permissions: z.object({ allow: rules, ask: rules, deny: rules }).optional()
});
const server = 'mcp__popact';

function normalizedRules(entries: string[] = []) {
  return new Set(entries.map(rule => rule.split('(', 1)[0].toLowerCase().replace(/[-.]/g, '_')));
}

function matchesClaudeRule(entry: string, tool: string, restricted: boolean) {
  // An input-specific rule is an explicit choice for this tool.
  const pattern = entry.split('(', 1)[0];
  if (pattern === tool || pattern === server) return true;
  if (!pattern.includes('*')) return false;
  if (!restricted && !pattern.startsWith(server + '__')) return false;
  // Claude tool names are case-sensitive on every OS. Match '*' between literal segments.
  const [prefix, ...parts] = pattern.split('*');
  const suffix = parts.pop() ?? '';
  if (!tool.startsWith(prefix) || !tool.endsWith(suffix)) return false;
  let offset = prefix.length;
  for (const part of parts) {
    const index = tool.indexOf(part, offset);
    if (index === -1) return false;
    offset = index + part.length;
  }
  return offset <= tool.length - suffix.length;
}

type Permissions = NonNullable<z.infer<typeof settingsSchema>['permissions']>;

function missingRules(agent: DesktopAgent, permissions: Permissions, names: string[]) {
  const tools = names.map(tool => server + '__' + tool);
  const restrictions = [...(permissions.ask ?? []), ...(permissions.deny ?? [])];
  if (agent === 'Claude Code') {
    return tools.filter(tool => !restrictions.some(entry => matchesClaudeRule(entry, tool, true)) &&
      !permissions.allow?.some(entry => matchesClaudeRule(entry, tool, false)));
  }
  const allowed = normalizedRules(permissions.allow);
  const restricted = normalizedRules(restrictions);
  if (allowed.has(server) || allowed.has(server + '__*') || restricted.has('mcp__*') ||
      restricted.has(server) || restricted.has(server + '__*')) return [];
  return tools.filter(tool => !allowed.has(tool) && !restricted.has(tool));
}

function addSceneRules(agent: DesktopAgent, text: string, names: string[]) {
  const errors: ParseError[] = [];
  let json = text.replace(/^\uFEFF/, '');
  const jsonc = agent === 'WorkBuddy';
  const parsed: unknown = parse(json, errors, { allowTrailingComma: jsonc, disallowComments: !jsonc });
  if (errors.length) throw new Error('Invalid ' + agent + ' settings JSON.');
  const { permissions } = settingsSchema.parse(parsed);
  const formattingOptions = { insertSpaces: true, tabSize: 2, eol: text.includes('\r\n') ? '\r\n' : '\n' };
  for (const rule of missingRules(agent, permissions ?? {}, names)) {
    json = applyEdits(json, modify(json, ['permissions', 'allow', -1], rule, { formattingOptions }));
  }
  return text.startsWith('\uFEFF') ? '\uFEFF' + json : json;
}

async function readOptional(path: string) {
  try { return await readFile(path, 'utf8'); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

async function updateSettingsFile(settings: string, update: (text: string) => string) {
  await mkdir(dirname(settings), { recursive: true, mode: 0o700 });
  const path = await realpath(settings).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return settings;
    throw error;
  });
  for (let attempt = 0; attempt < 3; attempt++) {
    const previous = await readOptional(path);
    const updated = update(previous ?? '{}\n');
    if (updated === previous) return;
    const temp = path + '.' + randomUUID() + '.tmp';
    try {
      await writeFile(temp, updated, { flag: 'wx', mode: 0o600 });
      if (previous === undefined) {
        // A concurrent first launch may already have created the user's settings.
        try { await link(temp, path); }
        catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'EEXIST') continue;
          throw error;
        }
      } else {
        if (await readOptional(path) !== previous) continue;
        await rename(temp, path);
      }
      return;
    } finally {
      await rm(temp, { force: true });
    }
  }
  throw new Error('Agent settings changed during connection.');
}

export function desktopAgentConfigDir(agent: DesktopAgent, home: string, env = process.env) {
  const { variable, folder } = profiles[agent];
  return env[variable]?.trim() || join(home, folder);
}

export async function configureSceneApprovals(agent: DesktopAgent, configDir: string, studioDir: string) {
  const settings = resolve(configDir, 'settings.json');
  const profile = createHash('sha256').update(settings).digest('hex');
  // Older receipts were empty and covered only the initial five scene tools.
  const receipt = join(studioDir, profiles[agent].id + '-approvals-' + profile);
  const previous = await readOptional(receipt);
  const seeded = new Set(previous === ''
    ? ['update_scene', 'report_scene_progress', 'set_view', 'preview_timeline', 'export_viewport']
    : previous?.split('\n'));
  const added = studioToolNames.filter(name => !seeded.has(name));
  if (!added.length) return;
  await updateSettingsFile(settings, text => addSceneRules(agent, text, added));
  const temp = receipt + '.' + randomUUID() + '.tmp';
  try {
    await writeFile(temp, [...seeded, ...added].join('\n'), { flag: 'wx', mode: 0o600 });
    await rename(temp, receipt);
  } finally {
    await rm(temp, { force: true });
  }
}

const workBuddyMcpSchema = z.object({
  mcpServers: z.object({
    popact: z.object({
      type: z.literal('stdio').optional(),
      url: z.never().optional(),
      env: z.record(z.string(), z.string()).optional()
    }).passthrough().optional()
  }).optional()
});

export async function configureWorkBuddyMcp(configDir: string, connection: CodexConfiguration['connection']) {
  await updateSettingsFile(join(configDir, 'mcp.json'), text => {
    // WorkBuddy reads mcp.json with JSON.parse, unlike its JSONC settings file.
    let json = text;
    const current = workBuddyMcpSchema.parse(JSON.parse(json)).mcpServers?.popact;
    const env = { ...current?.env };
    // Remove overrides owned by an earlier installation before applying this launch's values.
    delete env.STUDIO_USER_DATA;
    delete env.ELECTRON_RUN_AS_NODE;
    Object.assign(env, connection.env, { STUDIO_MCP_AGENT: 'workbuddy' });
    const target = { command: connection.command, args: connection.args, env };
    const formattingOptions = { insertSpaces: true, tabSize: 2, eol: text.includes('\r\n') ? '\r\n' : '\n' };
    for (const [key, value] of Object.entries(target)) {
      if (isDeepStrictEqual(current?.[key], value)) continue;
      json = applyEdits(json, modify(json, ['mcpServers', 'popact', key], value, { formattingOptions }));
    }
    return json;
  });
}

const claudeServers = z.object({
  mcpServers: z.record(z.string(), z.unknown()).optional()
});

export async function registeredAgent(agent: DesktopAgent, home: string, connection: CodexConfiguration['connection'], env = process.env) {
  const path = agent === 'WorkBuddy' ? join(desktopAgentConfigDir(agent, home, env), 'mcp.json')
    : resolve(env.CLAUDE_CONFIG_DIR?.trim() || home, '.claude.json');
  const raw = await readOptional(path);
  if (!raw) return false;
  const current = workBuddyMcpSchema.parse(JSON.parse(raw.replace(/^\uFEFF/, ''))).mcpServers?.popact;
  return !!current && current.disabled !== true && current.enabled !== false &&
    current.command === connection.command && isDeepStrictEqual(current.args, connection.args) &&
    current.env?.STUDIO_USER_DATA === connection.env.STUDIO_USER_DATA &&
    Object.entries(connection.env).every(([key, value]) => current.env?.[key] === value);
}

export async function configureClaudeConnection(home: string, connection: CodexConfiguration['connection'], env = process.env) {
  const path = resolve(env.CLAUDE_CONFIG_DIR?.trim() || home, '.claude.json');
  await updateSettingsFile(path, text => {
    const json = text.replace(/^\uFEFF/, '');
    const { mcpServers } = claudeServers.parse(JSON.parse(json));
    const current = mcpServers?.popact;
    const stdio = z.object({
      type: z.literal('stdio').optional(),
      env: z.record(z.string(), z.string()).optional()
    }).passthrough().safeParse(current);
    const previous = stdio.success ? stdio.data : undefined;
    const env = { ...previous?.env };
    delete env.STUDIO_USER_DATA;
    delete env.ELECTRON_RUN_AS_NODE;
    const registration = { ...previous, type: 'stdio', ...connection,
      env: { ...env, ...connection.env, STUDIO_MCP_AGENT: 'Claude Code' } };
    if (isDeepStrictEqual(current, registration)) return text;
    const edits = modify(json, ['mcpServers', 'popact'], registration, {
      formattingOptions: { insertSpaces: true, tabSize: 2, eol: text.includes('\r\n') ? '\r\n' : '\n' }
    });
    return text.slice(0, text.length - json.length) + applyEdits(json, edits);
  });
}
