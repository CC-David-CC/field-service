import {clientVisitBrief} from './first-client-visits.mjs';

function element(tag, text) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  return node;
}

function field(label, control) {
  const node = element('label', label + ' ');
  node.style.display = 'block';
  node.append(control);
  return node;
}

function input(name, type = 'text') {
  const node = element('input');
  node.name = name;
  node.type = type;
  node.required = true;
  node.autocomplete = 'off';
  return node;
}

export function installWorkVisits(studio, context, signal, {vacancy,restoration,equipment,warranty,metering,publicWorks,preferredAssignment}) {
  const launch = element('button', 'Team visits');
  launch.type = 'button';
  studio.element.querySelector('.binary-studio-tools').append(launch);
  launch.addEventListener('click', () => open(), {signal});

  function open(assignment) {
    if (studio.element.querySelector('.field-service-team-visits')) return;
    const dialog = element('dialog');
    dialog.className = 'field-service-team-visits';
    dialog.setAttribute('aria-label', 'Team visits');
    dialog.style.cssText = 'width:min(35rem,90vw);max-height:85dvh;overflow:auto;overflow-wrap:anywhere';
    const body = element('section');
    const status = element('p');
    status.setAttribute('role', 'status');
    const close = element('button', 'Close');
    const end = () => dialog.close();
    close.onclick = end;
    dialog.append(element('h2', 'Team visits'), body, status, close);
    studio.element.append(dialog);
    dialog.showModal();
    signal.addEventListener('abort', end, {once:true});
    dialog.addEventListener('close', () => {
      signal.removeEventListener('abort', end);
      dialog.remove();
      if (!signal.aborted) launch.focus();
    }, {once:true});

    let busy = false;
    let managedBusiness;
    const requestIds = new Map();
    const personal = element('div');
    const administration = element('div');
    body.append(personal, administration);

    function current() {
      if (signal.aborted || !context.valid() || !dialog.open) throw new DOMException('Session ended', 'AbortError');
    }

    async function request(operation, fields = {}) {
      current();
      const result = await context.files.request(operation, {resource:'field-service', ...fields});
      current();
      return result;
    }

    async function run(work) {
      if (busy || !dialog.open) return;
      busy = true;
      body.inert = true;
      status.textContent = '';
      try { await work(); }
      catch (error) {
        if (dialog.open && error.name !== 'AbortError') {
          status.textContent = error.status === 403 ? 'Access refused. Refresh to see your current assignments.'
            : error.status === 409 ? 'The visit or project revision changed. Refresh assignments or reopen the saved project.'
              : error.message;
        }
      } finally {
        busy = false;
        body.inert = false;
      }
    }

    function button(label, action) {
      const control = element('button', label);
      control.type = 'button';
      control.onclick = () => void run(action);
      return control;
    }

    function form(label, controls, action) {
      const node = element('form');
      const submit = element('button', label);
      submit.type = 'submit';
      node.append(...controls, submit);
      node.onsubmit = event => { event.preventDefault(); void run(action); };
      return node;
    }

    function binding() {
      const file = studio.inspect();
      if (!managedBusiness || file.dirty || !(file.path || file.project) || !file.acceptedRevision) return null;
      const selector = file.project ? {project:file.project} : {path:file.path};
      return {business:managedBusiness, ...selector, revision:file.acceptedRevision};
    }

    async function showAssignments() {
      const result = await request('visit-list');
      const visits = assignment ? result.visits.filter(row => row.assignment === assignment) : result.visits;
      if (assignment && !visits.length) throw Error('This visit is no longer assigned to you.');
      const [checks, losses, service, callbacks, readings, works] = await Promise.all([
        vacancy && visits.length ? vacancy.list() : {checks:[]},
        restoration && visits.length ? restoration.list() : {assignments:[]},
        equipment && visits.length ? equipment.list() : {schedules:[]},
        warranty && visits.length ? warranty.list() : {callbacks:[]},
        metering && visits.length ? metering.list() : [],
        publicWorks && visits.length ? publicWorks.list() : [],
      ]);
      current();
      const inspections = new Set(checks.checks.map(check => check.id));
      const restorationVisits = new Set(losses.assignments);
      const serviceVisits = new Map(service.schedules.map(plan => [plan.assignment,plan.id]));
      const warrantyVisits = new Set(callbacks.callbacks.filter(row => row.technician).map(row => row.id));
      const meterVisits = new Set(readings.map(row => row.assignment));
      const worksVisits = new Set(works.map(row => row.assignment));
      personal.replaceChildren(element('h3', 'My assigned visits'), element('p', 'Your WebOS account ID is ' + context.owner),
        button('Refresh assignments', showAssignments));
      if (assignment) personal.append(button('All visits', async () => {
        assignment = null;
        await showAssignments();
        await showManager();
      }));
      const list = element('ul');
      for (const visit of visits) {
        const item = element('li');
        item.append(element('p', [visit.businessName,visit.title,visit.date,visit.start,visit.end].filter(Boolean).join(' · ')));
        if (visit.clientBrief) item.append(clientVisitBrief(visit.clientBrief));
        else if (visit.notes) item.append(element('p', visit.notes));
        if (inspections.has(visit.assignment)) {
          item.append(button(visit.acceptedRevision ? 'Review signed check' : 'Open property check', () => {
            dialog.addEventListener('close', () => vacancy.open(visit.assignment), {once:true});
            dialog.close();
          }));
        } else if (restorationVisits.has(visit.assignment)) {
          item.append(button('Open restoration', () => {
            dialog.close();
            restoration.open();
          }));
        } else if (serviceVisits.has(visit.assignment)) {
          item.append(button('Open equipment service', () => {
            dialog.addEventListener('close', () => equipment.open(serviceVisits.get(visit.assignment)), {once:true});
            dialog.close();
          }));
        } else if (warrantyVisits.has(visit.assignment)) {
          item.append(button('Open warranty callback', () => {
            dialog.addEventListener('close', () => warranty.open(visit.assignment), {once:true});
            dialog.close();
          }));
        } else if (meterVisits.has(visit.assignment)) {
          item.append(button(visit.acceptedRevision ? 'Review signed reading' : 'Open meter reading', () => {
            dialog.addEventListener('close', () => metering.open(visit.assignment), {once:true});
            dialog.close();
          }));
        } else if (worksVisits.has(visit.assignment)) {
          item.append(button(visit.acceptedRevision ? 'Review signed public works visit' : 'Open public works visit', () => {
            dialog.addEventListener('close', () => publicWorks.open(visit.assignment), {once:true});
            dialog.close();
          }));
        } else if (visit.acceptedRevision) item.append(element('p', 'Completed in revision ' + visit.acceptedRevision));
        else {
          const key = visit.assignment + '.' + visit.revision;
          if (!requestIds.has(key)) requestIds.set(key, crypto.randomUUID());
          item.append(button('Complete visit', async () => {
            const receipt = await request('visit-complete', {business:visit.business, assignment:visit.assignment,
              revision:visit.revision, requestId:requestIds.get(key)});
            await showAssignments();
            status.textContent = 'Visit completed in revision ' + receipt.acceptedRevision + '.';
          }));
        }
        list.append(item);
      }
      personal.append(visits.length ? list : element('p', 'You have no current visit assignments.'));
    }

    async function showManager() {
      const {businesses} = await request('team-list');
      const name = input('business-name');
      name.maxLength = 120;
      const teamForm = form('Create business', [field('Business name', name)], async () => {
        const result = await request('team-create', {business:crypto.randomUUID(), name:name.value.trim()});
        managedBusiness = result.business;
        await showManager();
        status.textContent = 'Business created.';
      });
      administration.replaceChildren();
      const teams = businesses.filter(team => team.role === 'manager');
      if (!teams.length) { administration.append(teamForm); return; }
      if (!teams.some(team => team.id === managedBusiness)) managedBusiness = teams[0].id;
      const business = element('select');
      business.name = 'business';
      business.append(...teams.map(team => new Option(team.name, team.id)));
      business.value = managedBusiness;
      business.onchange = () => void run(async () => { managedBusiness = business.value; await showManager(); });
      const worker = input('worker');
      worker.maxLength = 41;
      administration.append(element('h3', 'Manage visits'), field('Business', business), field('Worker account ID', worker),
        button('Add worker to business', async () => {
          const membership=await request('team-member', {business:managedBusiness, worker:worker.value.trim(), active:true});
          status.textContent = membership.invited ? 'Invitation sent. The worker can accept in My businesses.' : 'Worker membership confirmed.';
        }), button('Remove worker from business', async () => {
          const member = worker.value.trim();
          const prompt = element('p', 'Remove this worker and their visit assignments?');
          prompt.append(button('Confirm removal', async () => {
            await request('team-member', {business:managedBusiness, worker:member, active:false});
            await showManager();
            status.textContent = 'Worker membership removed.';
          }), button('Cancel', async () => prompt.remove()));
          worker.after(prompt);
        }), teamForm);
      const target = binding();
      if (!target) {
        administration.append(element('p', 'Save or reopen a Field Service project before assigning visits.'));
        return;
      }
      const [{visits, assignments}, {requirements,scopes}] = await Promise.all([
        request('visit-options',target),request('credential-options',target),
      ]);
      const checks = element('section');
      checks.setAttribute('aria-label','Credential checks');
      const keyFor = ({branch,job,visit}) => ({branch,job,visit});
      function matchingRequirement(visit) {
        return requirements.find(row => row.branch === visit.branch && row.job === visit.job && row.visit === visit.visit);
      }
      async function showCheck(selected) {
        const result = await request('credential-assess',{...target,...keyFor(selected)});
        checks.replaceChildren();
        if (!result) {
          checks.append(element('p','This visit has no credential requirement.'));
          return;
        }
        checks.append(element('h4',result.name + ' · ' + result.date),element('p','Required credential · ' + result.kind));
        const candidates = element('ul');
        for (const person of result.candidates) {
          const item = element('li',person.name + (person.eligible
            ? ' · Eligible · ' + person.issue + ' to ' + person.expiry : ' · Ineligible for this date and scope'));
          if (person.eligible && visits.includes(selected)) {
            item.append(button('Choose ' + person.name,() => {
              worker.value = person.id;
              status.textContent = person.name + ' selected for the visit.';
            }));
          }
          candidates.append(item);
        }
        checks.append(candidates);
        if (result.history.length) {
          const history = element('ul');
          for (const receipt of result.history) {
            history.append(element('li',receipt.person + ' · Eligible on ' + receipt.date + ' · ' +
              receipt.issued + ' to ' + receipt.expires + ' · Visit revision ' + receipt.revision +
              (receipt.revoked ? ' · Assignment revoked' : '')));
          }
          checks.append(element('h4','Recorded assignment checks'),history);
        }
      }
      if (visits.length) {
        const visit = element('select');
        visit.name = 'visit';
        visits.forEach((item, index) => visit.add(new Option([item.title,item.date,item.start].filter(Boolean).join(' · '), String(index))));
        const minutes = input('minutes', 'number');
        minutes.min = 1;
        minutes.max = 1440;
        minutes.value = 60;
        administration.append(form('Assign visit', [field('Scheduled visit', visit),field('Access minutes', minutes)], async () => {
          const selected = visits[Number(visit.value)];
          const result = await request('visit-assign', {...target, branch:selected.branch, job:selected.job, visit:selected.visit,
            worker:worker.value.trim(), minutes:Number(minutes.value)});
          await showManager();
          status.textContent = 'Visit assigned. Business ' + managedBusiness + ' · Assignment ' + result.assignment + '.';
        }));
        if (scopes.length) {
          const scope = element('select');
          scope.required = true;
          scopes.forEach(row => scope.add(new Option(row.name,row.id)));
          const kind = input('credential-kind');
          kind.maxLength = 80;
          function showRequirement() {
            const row = matchingRequirement(visits[Number(visit.value)]);
            kind.value = row?.kind ?? '';
            scope.value = row?.scope ?? scopes[0].id;
            checks.replaceChildren();
          }
          visit.addEventListener('change',showRequirement,{signal});
          showRequirement();
          administration.append(form('Save credential requirement',[field('Credential scope',scope),field('Credential type',kind)],async () => {
            const selected = visits[Number(visit.value)];
            const key = keyFor(selected);
            const values = {...target,...key,scope:scope.value,kind:kind.value.trim().toLowerCase()};
            const prior = matchingRequirement(selected);
            if (prior?.scope === values.scope && prior.kind === values.kind) {
              await showCheck(selected);
              return;
            }
            const retry = JSON.stringify([prior?.id,values]);
            if (!requestIds.has(retry)) requestIds.set(retry,crypto.randomUUID());
            const saved = await request('credential-require',{...values,target:requestIds.get(retry)});
            if (prior) requirements.splice(requirements.indexOf(prior),1);
            requirements.push({...key,id:saved.id,scope:scope.value,kind:values.kind});
            await showCheck(selected);
            status.textContent = 'Credential requirement saved for the scheduled visit.';
          }),button('Check scheduled visit credentials',() => showCheck(visits[Number(visit.value)])));
        }
      }
      if (assignments.length) {
        const list = element('ul');
        for (const assignment of assignments) {
          const state = assignment.acceptedEdition ? 'Completed' : assignment.revoked ? 'Revoked'
            : Date.parse(assignment.expires) <= Date.now() ? 'Expired' : 'Expires ' + assignment.expires;
          const item = element('li', [assignment.job,assignment.visit,assignment.worker,state].join(' · '));
          if (matchingRequirement(assignment)) item.append(button('Review assignment credential',() => showCheck(assignment)));
          if (!assignment.revoked && !assignment.acceptedEdition) item.append(button('Revoke visit assignment', async () => {
            await request('visit-revoke', {...target, assignment:assignment.id});
            await showManager();
            status.textContent = 'Visit assignment revoked.';
          }));
          list.append(item);
        }
        administration.append(list);
      }
      administration.append(checks);
    }

    void run(async () => { await showAssignments(); if (!assignment) await showManager(); });
  }
  if (preferredAssignment) open(preferredAssignment);
}
