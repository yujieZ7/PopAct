import { BoxIcon, ImageIcon, VideoIcon } from 'lucide-react';
import type { ServiceId } from './plugin-settings';

export const publicServices = [
  { id: 'generation', skillName: 'studio-generate-model', name: 'api.generate3d', tabName: 'api.tab3d', summary: 'api.modelSummary', description: 'api.generateFromTextOrImage', icon: BoxIcon },
  { id: 'image', skillName: 'studio-generate-image', name: 'api.generateImage', tabName: 'api.tabImage', summary: 'api.imageSummary', description: 'api.generateImageDescription', icon: ImageIcon },
  { id: 'video', skillName: 'studio-generate-video', name: 'api.generateVideo', tabName: 'api.generateVideo', summary: 'api.videoSummary', description: 'api.generateVideoDescription', icon: VideoIcon },
] as const satisfies ReadonlyArray<{ id: ServiceId; skillName: string; name: string; tabName: string; summary: string; description: string; icon: typeof BoxIcon }>;

export const settingsKey = 'studio.plugins.3d-generation';
