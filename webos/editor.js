import '../src/styles/tokens.css';
import '../src/styles/base.css';
import '../src/styles/components.css';
import '../src/styles/shell.css';
import '../src/styles/views.css';
import '../src/styles/print.css';
import {app} from '../src/app.js';
import {createStore,COLLECTIONS} from '../src/core/store.js';
import {createMemoryBackend} from '../src/core/backend.js';
import {validateBackup} from '../src/core/backup.js';
import {setMoneyDefaults} from '../src/core/money.js';
import {buildShell} from '../src/ui/shell.js';
import {startViews} from '../src/ui/viewhost.js';
import {initTheme} from '../src/ui/theme.js';
import {replaceProjectFiles,projectFile} from '../src/files.js';

function attachments(collections) {
  const refs = ['clients','requests','quotes','jobs','invoices'].flatMap(key =>
    collections[key].flatMap(record => record.attachments || []));
  return refs.concat(collections.expenses.flatMap(row => row.receipt ? [row.receipt] : []));
}
window.mountJsonProject({app:'field-service',version:1,async prepare(doc,identity){
  const backup=doc?.backup;
  let files=new Map();
  if (doc) {
    const problem=validateBackup(backup);
    if (problem || backup.version!==1) throw Error(problem || 'Invalid Field Service backup version.');
    for(const key of COLLECTIONS) {
      const rows=backup.collections[key];
      if (!Array.isArray(rows) || rows.some(r=>!r.id) || new Set(rows.map(r=>r.id)).size!==rows.length)
        throw Error('Invalid Field Service collection: '+key);
    }
    const clients=new Set(backup.collections.clients.map(c=>c.id));
    for(const job of backup.collections.jobs) {
      if(!clients.has(job.clientId) || !Array.isArray(job.visits) || job.visits.some(v=>!v?.id))
        throw Error('Invalid job client or visit.');
    }
    files=window.projectAttachments.unpack(attachments(backup.collections),doc.files);
  }
  const store=createStore({backend:createMemoryBackend(backup || {})});
  await store.init();
  let shell,views,unsubscribe;
  return {
    activate(changed){
      app.env='webos';app.store=store;app.user={uuid:identity.owner,username:identity.displayName};
      replaceProjectFiles(files);
      history.replaceState({},'',location.pathname+location.search+'#/clients');
      initTheme();setMoneyDefaults({currency:store.state.settings.currency});
      shell=buildShell();document.querySelector('#app').replaceChildren(shell.root);views=startViews(shell.main);
      unsubscribe=store.subscribe(names=>{
        if(names.has('settings'))setMoneyDefaults({currency:store.state.settings.currency});
        if([...names].some(n=>COLLECTIONS.includes(n) || n==='settings'))changed();
      });
    },
    dispose(){unsubscribe();views.dispose();shell.dispose();store.close();},
    async snapshot(){
      const collections=structuredClone(Object.fromEntries(COLLECTIONS.map(c=>[c,store.all(c)])));
      return {backup:{format:'field-service-backup',version:1,settings:structuredClone(store.state.settings),collections},
        files:await window.projectAttachments.pack(attachments(collections),projectFile)};
    }
  };
}});
