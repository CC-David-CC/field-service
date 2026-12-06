import '../src/styles/tokens.css';
import '../src/styles/base.css';
import '../src/styles/components.css';
import '../src/styles/shell.css';
import '../src/styles/views.css';
import '../src/styles/print.css';
import { app } from '../src/app.js';
import { createMemoryBackend } from '../src/core/backend.js';
import { setMoneyDefaults } from '../src/core/money.js';
import { availableBranchProfile, branchDocuments, branchSummary } from '../src/core/branches.js';
import { validateProjectBackup } from '../src/core/project.js';
import { createStore, COLLECTIONS } from '../src/core/store.js';
import { replaceProjectFiles, projectFile } from '../src/files.js';
import { branchTools } from '../src/ui/branches.js';
import { buildShell } from '../src/ui/shell.js';
import { initTheme } from '../src/ui/theme.js';
import { startViews } from '../src/ui/viewhost.js';
import { CURRENCIES } from '../src/core/settings.js';

function attachments(collections) {
  const refs = ['clients', 'requests', 'quotes', 'jobs', 'invoices'].flatMap((name) =>
    collections[name].flatMap((record) => record.attachments || []));
  return refs.concat(collections.expenses.flatMap(({ receipt }) => receipt ? [receipt] : []));
}

async function prepareBranch(profile, document, currency) {
  let files = new Map();
  if (document) {
    validateProjectBackup(document.backup);
    files = window.projectAttachments.unpack(attachments(document.backup.collections), document.files);
  }
  const seed = document?.backup ?? (currency ? { settings: { currency } } : {});
  const store = createStore({ backend: createMemoryBackend(seed) });
  await store.init();
  return { profile, store, files };
}

async function snapshotBranch({ store, files }) {
  const collections = structuredClone(Object.fromEntries(COLLECTIONS.map((name) => [name, store.all(name)])));
  return {
    backup: { format: 'field-service-backup', version: 1, settings: structuredClone(store.state.settings), collections },
    files: await window.projectAttachments.pack(attachments(collections), (path) => projectFile(path, files)),
  };
}

window.mountJsonProject({
  app: 'field-service',
  version: 1,
  async prepare(doc, identity) {
    const branches = [];
    try {
      for (const { profile, document } of branchDocuments(doc)) branches.push(await prepareBranch(profile, document));
    } catch (error) {
      throw new Error('Invalid Field Service project or document. ' + error.message);
    }
    let active;
    let shell;
    let views;
    let changed;
    const subscriptions = new Map();

    function switchBranch(branch) {
      views?.dispose();
      shell?.dispose();
      app.env = 'webos';
      app.branch = branch.profile;
      app.store = branch.store;
      app.user = { uuid: identity.owner, username: identity.displayName };
      replaceProjectFiles(branch.files);
      if (active !== branch) history.replaceState({}, '', location.pathname + location.search + '#/clients');
      active = branch;
      initTheme();
      setMoneyDefaults({ currency: branch.store.state.settings.currency });
      if (!subscriptions.has(branch)) {
        subscriptions.set(branch, branch.store.subscribe((names) => {
          if (active === branch && names.has('settings')) setMoneyDefaults({ currency: branch.store.state.settings.currency });
          if ([...names].some((name) => COLLECTIONS.includes(name) || name === 'settings')) changed();
        }));
      }
      shell = buildShell({ branchTools: branchTools(branches, branch, {
        canLeave: () => views.canLeave(), switchBranch, saveBranch, report,
      }) });
      document.querySelector('#app').replaceChildren(shell.root);
      views = startViews(shell.main);
    }

    async function saveBranch(existing, fields) {
      const profile = availableBranchProfile(branches, existing, fields);
      if (existing) {
        existing.profile = profile;
        changed();
        switchBranch(existing);
        return;
      }
      if (!CURRENCIES.includes(fields.currency)) throw new Error('Choose a supported currency.');
      const branch = await prepareBranch(profile, null, fields.currency);
      branches.push(branch);
      changed();
      switchBranch(branch);
    }

    function report(range) {
      const now = new Date();
      return branches.map(({ profile, store }) => branchSummary(profile, store, range, now));
    }

    return {
      activate(onChange) {
        changed = onChange;
        switchBranch(branches[0]);
      },
      openRecord({branch,job,id}) {
        const selected = branch==='@primary' ? branches[0] : branches.find(item=>item.profile?.id===branch);
        const saved = selected?.store.get('jobs',job);
        if (!saved?.visits?.some(visit=>visit.id===id)) return false;
        if (selected!==active) switchBranch(selected);
        location.hash = '#/jobs/'+encodeURIComponent(job)+'?visit='+encodeURIComponent(id);
        return true;
      },
      async snapshot() {
        const [primary, ...rest] = await Promise.all(branches.map(async (branch) => ({
          branch: branch.profile, document: await snapshotBranch(branch),
        })));
        return {
          ...primary.document,
          ...(primary.branch ? { branch: primary.branch } : {}),
          ...(rest.length ? { branches: rest } : {}),
        };
      },
      dispose() {
        for (const unsubscribe of subscriptions.values()) unsubscribe();
        views.dispose();
        shell.dispose();
        for (const branch of branches) branch.store.close();
      },
    };
  },
});
