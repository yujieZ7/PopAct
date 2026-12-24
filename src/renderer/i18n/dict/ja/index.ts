import start from './start';
import workspace from './workspace';
import plugins from './plugins';
import skills from './skills';
import assets from './assets';

export default { ...start, ...workspace, ...plugins, ...skills, ...assets };
