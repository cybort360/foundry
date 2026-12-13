// Browser entry for /builder.js: FOUNDRY Studio (v0.6). The studio lives in web/studio/; this
// entry keeps the v0.2 module URL working and re-exports its public surface.
export {mountWorkspace, type WorkspaceDeps} from './studio/workspace.ts';
export {blankSpec, exportEnvelope, parseImport} from './studio/model.ts';
export {listProjects, loadProject, createProject, duplicateProject, deleteProject, saveProject} from './studio/projects.ts';
