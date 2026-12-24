import type { SkillCopy, SkillDocument } from '../shared/skills';
import type { useLanguage } from './language';

type Translate = ReturnType<typeof useLanguage>['t'];

export function skillPrompt(skill: SkillDocument, t: Translate) {
  return skill.example?.trim() ? skill.example : t('skills.examplePrompt', { name: skill.name });
}

export async function copySkillPrompts(skills: readonly (string | SkillDocument)[], t: Translate, copy?: SkillCopy) {
  const documents = await Promise.all(skills.map(skill =>
    typeof skill === 'string' ? window.studio.readSkill(skill, copy) : skill));
  await navigator.clipboard.writeText(documents.map(skill => skillPrompt(skill, t)).join('\n\n'));
}
