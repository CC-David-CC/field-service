import {createAppProjectStore, mountBinaryStudio} from './binary-studio.mjs';
import manifest from './app.json' with {type:'json'};

const projectStore = createAppProjectStore({resource:manifest.id, name:manifest.name, maxBytes:128 * 1024 * 1024});

export function mount(host) {
  const view = mountBinaryStudio(host, {
    name:manifest.name, extension:manifest.extension, openExtensions:[manifest.extension],
    browserSession:true, scopedStorage:true, projectStore, branchApp:manifest.id,
  });
  if (host.session().public.kind !== 'registered') return view;
  const controller = new AbortController();
  const dispose = view.dispose;
  view.dispose = () => { controller.abort(); dispose(); };
  view.ready.then(async () => {
    const context = await host.storage.workspaceFileContext();
    if (!context.valid() || controller.signal.aborted) return;
    const {installResidentRepairs} = await import('./resident-repairs.mjs');
    installResidentRepairs(view, context, controller.signal, 'field');
    const {installWorkVisits} = await import('./native/work-visits.mjs');
    if (context.valid() && !controller.signal.aborted) installWorkVisits(view, context, controller.signal);
  }).catch(error => {
    if (!controller.signal.aborted && ![403,404].includes(error.status)) console.warn('Field Service team controls unavailable.', error.message);
  });
  return view;
}
