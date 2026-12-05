const title = 'New client visits';

function node(tag, text) {
  const value = document.createElement(tag);
  if (text != null) value.textContent = text;
  return value;
}

function field(label, input) {
  const wrapper = node('label',label);
  wrapper.className = 'staff-field';
  wrapper.append(input);
  return wrapper;
}

function choices(rows, label) {
  const select = node('select');
  select.required = true;
  select.add(new Option('Choose an option',''));
  rows.forEach((row,index) => select.add(new Option(label(row),String(index))));
  if (rows.length === 1) select.selectedIndex = 1;
  return select;
}

function textArea() {
  const input = node('textarea');
  input.maxLength = 1800;
  input.required = true;
  return input;
}

export function clientVisitBrief(data) {
  const details = node('dl');
  for (const [label,value] of [
    ['Client',data.client],['Property',data.property],['Address',data.address],
    ['Site contact',data.contact],['Phone',data.phone],['Email',data.email],
    ['Agreed scope',data.scope],['Visit instructions',data.instructions],
  ]) {
    if (value) details.append(node('dt',label),node('dd',value));
  }
  return details;
}

export function installFirstClientVisits(studio,context,signal) {
  const launch = node('button',title);
  launch.type = 'button';
  studio.element.querySelector('.binary-studio-tools').append(launch);
  launch.addEventListener('click',open,{signal});

  function open() {
    if (signal.aborted || !context.valid() || studio.element.querySelector('dialog[open]')) return;
    const dialog = node('dialog'), header = node('header'), top = node('div');
    const status = node('p'), close = node('button','Close'), body = node('section');
    dialog.className = 'binary-studio-staff';
    dialog.setAttribute('aria-label',title);
    status.setAttribute('role','status');
    close.type = 'button';
    const end = () => dialog.close();
    close.onclick = end;
    top.append(node('h2',title),close);
    header.append(top,status);
    dialog.append(header,body);
    studio.element.append(dialog);
    dialog.showModal();
    signal.addEventListener('abort',end,{once:true});
    dialog.addEventListener('close',() => {
      signal.removeEventListener('abort',end);
      dialog.remove();
      if (!signal.aborted) launch.focus();
    },{once:true});

    const targets = new Map();
    const downloaded = new Set();
    function current() {
      if (!dialog.open || signal.aborted || !context.valid()) throw new DOMException('Client handoff closed.','AbortError');
    }
    async function request(resource, operation, fields={}) {
      current();
      const result = await context.files.request(operation,{resource,...fields});
      current();
      return result;
    }
    function work(operation, fields) {
      return request('field-service','first-client-work-' + operation,fields);
    }
    function sign(operation, data) {
      const key = JSON.stringify([operation,data]);
      if (!targets.has(key)) targets.set(key,crypto.randomUUID());
      return work(operation,{...data,target:targets.get(key)});
    }
    async function run(action) {
      if (body.inert || !dialog.open) return;
      status.textContent = '';
      body.inert = true;
      try { status.textContent = (await action()) ?? ''; }
      catch (error) {
        if (dialog.open && error.name !== 'AbortError') status.textContent = error.message;
      } finally { body.inert = false; }
    }
    function button(label, action) {
      const item = node('button',label);
      item.type = 'button';
      item.onclick = () => run(action);
      return item;
    }
    function form(label, controls, action) {
      const item = node('form');
      const submit = node('button',label);
      submit.type = 'submit';
      item.append(...controls,submit);
      item.onsubmit = event => { event.preventDefault(); void run(action); };
      return item;
    }
    function back() {
      return button('All client handoffs',directory);
    }
    async function projects(resource) {
      const rows = [];
      let after = null;
      do {
        const page = await request(resource,'project-list',{after});
        rows.push(...page.projects);
        after = page.next;
      } while (after);
      return rows;
    }
    function sourceOptions(resource, saved, values) {
      return work('options',{source:resource,start:values.id ?? null,business:values.business ?? null,
        scope:values.scope ?? null,project:saved.id,revision:saved.acceptedRevision});
    }

    async function directory() {
      const data = await work('list');
      body.replaceChildren();
      if (data.scopes.length) body.append(button('Start a client handoff',() => chooseOpportunity(data.scopes)));
      if (!data.handoffs.length) body.append(node('p','No client handoffs to show.'));
      for (const handoff of data.handoffs) {
        const card = node('article');
        const state = handoff.visit ? 'Visit staffed' : handoff.agreement?.accepted === true ? 'Agreement accepted'
          : handoff.agreement?.accepted === false ? 'Agreement declined' : handoff.agreement ? 'Awaiting customer signature' : 'Awaiting service agreement';
        card.append(node('h3',handoff.title),node('p',handoff.client + ' · ' + handoff.business + ' · ' + handoff.scope),
          node('p',state),button('Open client handoff',() => details(handoff)));
        body.append(card);
      }
    }

    async function chooseOpportunity(scopes) {
      const books = await projects('crm');
      const selectedScope = choices(scopes,s => s.businessName + ' · ' + s.name);
      const selectedProject = choices(books,p => p.title);
      body.replaceChildren(back(),node('h3','Select a won CRM opportunity'));
      if (!books.length) {
        body.append(node('p','Save the opportunity in CRM first.'));
        return;
      }
      body.append(form('Find won opportunities',[field('Business and scope',selectedScope),field('Saved CRM project',selectedProject)],async () => {
        const location = scopes[selectedScope.value], saved = books[selectedProject.value];
        const result = await sourceOptions('crm',saved,location);
        const rows = result.deals, customers = result.customers;
        if (!rows.length || !customers.length) throw Error('Choose a project with a won opportunity and an accepted customer account.');
        const deal = choices(rows,d => d.title + ' · ' + d.company);
        const customer = choices(customers,c => c.name);
        body.replaceChildren(back(),node('h3','Hand off the won opportunity'),
          form('Send to Contracts',[field('Won opportunity',deal),field('Customer account',customer)],async () => {
            const selected = rows[deal.value];
            await sign('submit',{business:location.business,scope:location.scope,project:saved.id,revision:saved.acceptedRevision,
              pipeline:selected.pipeline,deal:selected.deal,customer:customers[customer.value].id});
            await directory();
            return 'Opportunity sent for service agreement review.';
          }));
      }));
    }

    async function chooseAgreement(handoff) {
      const books = await projects('contracts');
      const selectedProject = choices(books,p => p.title);
      body.replaceChildren(back(),node('h3',handoff.title));
      if (!books.length) {
        body.append(node('p','Save the service agreement and its PDF in Contracts first.'));
        return;
      }
      body.append(form('Find service agreements',[field('Saved Contracts project',selectedProject)],async () => {
        const saved = books[selectedProject.value];
        const docs = await sourceOptions('contracts',saved,{id:handoff.id});
        if (!docs.length) throw Error('Choose a project with an active service agreement and its PDF.');
        const contract = choices(docs,d => d.title + ' · ' + d.name);
        const terms = textArea();
        body.replaceChildren(back(),node('h3',handoff.title),form('Send agreement to customer',[
          field('Service agreement PDF',contract),field('Agreed service scope',terms)],async () => {
          const doc = docs[contract.value];
          await sign('offer',{start:handoff.id,project:saved.id,revision:saved.acceptedRevision,contract:doc.contract,
            document:doc.document,proof:doc.sha256,terms:terms.value.trim()});
          await directory();
          return 'The service agreement is awaiting the customer’s signature.';
        }));
      }));
    }

    async function downloadAgreement(handoff) {
      const {id,sha256} = handoff.agreement;
      const copy = await work('pdf',{start:handoff.id,agreement:id});
      const bytes = Uint8Array.from(atob(copy.data),value => value.charCodeAt(0));
      const digest = new Uint8Array(await crypto.subtle.digest('SHA-256',bytes));
      current();
      const hex = Array.from(digest,value => value.toString(16).padStart(2,'0')).join('');
      if (hex !== sha256 || copy.sha256 !== hex) throw Error('The PDF differs from the addressed agreement.');
      const url = URL.createObjectURL(new Blob([bytes],{type:'application/pdf'}));
      const link = node('a');
      link.href = url;
      link.download = copy.name;
      dialog.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url),3000);
      downloaded.add(id);
      return 'Original agreement verified and downloaded.';
    }

    function details(handoff) {
      body.replaceChildren(back(),node('h3',handoff.title),node('p',handoff.client + ' · ' + handoff.business + ' · ' + handoff.scope));
      if (handoff.agreement) {
        const agreement = handoff.agreement;
        body.append(node('h4',agreement.title),node('p',agreement.scope));
        if (agreement.canDownload) body.append(button('Download signed offer PDF',() => downloadAgreement(handoff)));
        if (agreement.accepted === null && handoff.isCustomer) {
          const reply = async accepted => {
            if (!downloaded.has(agreement.id)) throw Error('Download and review the original agreement before signing.');
            await sign('reply',{start:handoff.id,agreement:agreement.id,proof:agreement.sha256,accepted});
            await directory();
            return accepted ? 'Service agreement signed.' : 'Service agreement declined.';
          };
          body.append(button('Sign service agreement',() => reply(true)),button('Decline service agreement',() => reply(false)));
        } else if (agreement.accepted === true) body.append(node('p','Customer signature recorded.'));
        else if (agreement.accepted === false) body.append(node('p','Customer declined the agreement.'));
      }
      if (handoff.visit) {
        body.append(node('p','First visit staffed.'));
        if (!handoff.isCustomer) body.append(clientVisitBrief(handoff.visit));
      } else if (handoff.agreement?.accepted === true && handoff.canDispatch) {
        body.append(button('Staff the first visit',() => chooseVisit(handoff)));
      } else if ((!handoff.agreement || handoff.agreement.accepted === false) && handoff.canOffer) {
        body.append(button('Choose a service agreement',() => chooseAgreement(handoff)));
      }
    }

    async function chooseVisit(handoff) {
      const [properties, fieldBooks] = await Promise.all([projects('property-management'),projects('field-service')]);
      const propertyProject = choices(properties,p => p.title), fieldProject = choices(fieldBooks,p => p.title);
      body.replaceChildren(back(),node('h3',handoff.title));
      if (!properties.length || !fieldBooks.length) {
        body.append(node('p','Save the property and the destination Field Service project first.'));
        return;
      }
      body.append(form('Find sites and staffed shifts',[field('Saved Property Management project',propertyProject),
        field('Destination Field Service project',fieldProject)],async () => {
        const property = properties[propertyProject.value], destination = fieldBooks[fieldProject.value];
        const binding = {start:handoff.id,fieldProject:destination.id,fieldRevision:destination.acceptedRevision};
        const [sites,roster] = await Promise.all([
          sourceOptions('property-management',property,{id:handoff.id}),work('roster',binding),
        ]);
        if (!sites.length) throw Error('Select a project with an active property and its street address.');
        if (!roster.shifts.length) throw Error('Publish a staffed shift in this business scope that ends within the next 24 hours.');
        const site = choices(sites,s => s.name + ' · ' + s.addressText);
        const shift = choices(roster.shifts,s => [s.site,s.date,s.start + '–' + s.end,s.zone,s.workerName].join(' · '));
        const branch = choices(roster.branches,b => (b.name || 'Primary branch') + (b.zone ? ' · ' + b.zone : ''));
        const instructions = textArea();
        body.replaceChildren(back(),node('h3',handoff.title),form('Assign first visit',[
          field('Existing property',site),field('Published Shifts assignment',shift),
          field('Field Service branch',branch),field('Visit instructions',instructions)],async () => {
          const location = sites[site.value], duty = roster.shifts[shift.value];
          await sign('dispatch',{...binding,agreement:handoff.agreement.id,propertyProject:property.id,
            propertyRevision:property.acceptedRevision,book:location.book,property:location.property,branch:roster.branches[branch.value].id,
            board:duty.board,version:duty.version,shift:duty.shift,instructions:instructions.value.trim()});
          await directory();
          return 'The first visit has been saved and assigned.';
        }));
      }));
    }

    void run(directory);
  }
}
