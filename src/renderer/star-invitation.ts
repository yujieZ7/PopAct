import type { ProjectSummary } from '../shared/project';
import type { VideoExportStatus } from '../shared/video-export';
import { readPreference, savePreference } from './lib/preferences';

const key = 'studio.github.starInvitation.v1';
const cooldown = 14 * 24 * 60 * 60 * 1000;

interface Activity {
  projects: string[];
  exports: string[];
  days: string[];
  retryAt: number;
  createdAgain: boolean;
}

function load(): Activity | null {
  const raw = readPreference(key);
  if (raw === null) return { projects: [], exports: [], days: [], retryAt: 0, createdAgain: false };
  if (raw === 'done') return null;
  try {
    const value = JSON.parse(raw);
    if ([value.projects, value.exports, value.days].every(Array.isArray) &&
      Number.isFinite(value.retryAt) && typeof value.createdAgain === 'boolean') return value;
  } catch { /* A damaged preference should not produce another prompt. */ }
  return null;
}

let activity = load();

function persist() {
  const saved = savePreference(key, activity ? JSON.stringify(activity) : 'done');
  if (!saved) activity = null;
  return saved;
}

export function recordActiveDay(now = new Date()) {
  if (!activity || activity.retryAt || activity.days.length >= 5) return;
  const day = now.toDateString();
  if (!activity.days.includes(day)) {
    activity.days.push(day);
    persist();
  }
}

export function recordProjects(projects: ProjectSummary[], previous?: ProjectSummary[]) {
  if (!activity) return;
  if (activity.retryAt) {
    // A catalog reload or simply reopening a project is not a new creation.
    if (!previous || activity.createdAgain) return;
    const revisions = new Map(previous.map(project => [project.projectId, project.revision]));
    if (projects.some(({ projectId, revision }) => revision > (revisions.get(projectId) ?? -1))) {
      activity.createdAgain = true;
      persist();
    }
    return;
  }
  const ids = activity.projects;
  const before = ids.length;
  for (const { projectId } of projects) {
    if (ids.length >= 3) break;
    if (!ids.includes(projectId)) ids.push(projectId);
  }
  if (ids.length !== before) persist();
}

export function recordExport(job: VideoExportStatus & { verification?: true }) {
  if (job.state !== 'completed' || job.verification || !activity || activity.exports.includes(job.id)) return;
  if (activity.retryAt) {
    if (activity.createdAgain) return;
    activity.createdAgain = true;
  } else {
    if (activity.exports.length >= 2) return;
    activity.exports.push(job.id);
  }
  persist();
}

export function invitationFinished() {
  return !activity;
}

export function invitationDue(now = Date.now()) {
  if (!activity) return false;
  if (activity.retryAt) return activity.createdAgain && now >= activity.retryAt;
  return activity.exports.length >= 2 || activity.projects.length >= 3 ||
    (activity.days.length >= 5 && activity.projects.length > 0);
}

// Reserve each impression before opening. Quitting with the dialog open must not reset the limit.
export function claimInvitation(now = Date.now()) {
  if (!activity || !invitationDue(now)) return false;
  if (activity.retryAt) activity = null;
  else {
    activity.retryAt = now + cooldown;
    activity.createdAgain = false;
  }
  return persist();
}

export function dismissInvitation(now = Date.now()) {
  if (!activity?.retryAt) return;
  activity.retryAt = now + cooldown;
  activity.createdAgain = false;
  persist();
}

export async function visitGitHub() {
  await window.studio.openGitHub();
  activity = null;
  persist();
}

export function scheduleInvitation(show: () => void) {
  // Only invite on arrival. Never interrupt someone who has started interacting.
  if (!invitationDue()) return;
  const events = new AbortController();
  const timer = window.setTimeout(() => {
    events.abort();
    if (document.hidden || !document.hasFocus() ||
      document.querySelector('[role="dialog"], [role="alertdialog"], [data-slot="popover-content"], [role="menu"]')) return;
    if (claimInvitation()) show();
  }, 900);
  function cancel() {
    events.abort();
    window.clearTimeout(timer);
  }
  for (const type of ['pointerdown', 'keydown', 'wheel', 'blur']) {
    window.addEventListener(type, cancel, { capture: type !== 'blur', signal: events.signal });
  }
  return cancel;
}
