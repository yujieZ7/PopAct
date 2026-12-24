import start from './start';
import workspace from './workspace';
import plugins from './plugins';
import skills from './skills';
import assets from './assets';
import projectConnection from './project-connection';

export default { ...start, ...workspace, ...plugins, ...skills, ...assets, ...projectConnection };
