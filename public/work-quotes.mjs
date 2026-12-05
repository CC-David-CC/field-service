const title='Work quotes';

function node(tag,text) {
  const element=document.createElement(tag);
  if (text!==undefined) element.textContent=text;
  return element;
}

function field(name,input) {
  const label=node('label',name);
  label.className='staff-field';
  label.append(input);
  return label;
}

function fill(select,rows,text) {
  select.replaceChildren(new Option('Choose an option',''));
  for (const [i,row] of rows.entries()) select.add(new Option(text(row),String(i)));
  if (rows.length===1) select.selectedIndex=1;
  return select;
}

function choice(rows,text) {
  const select=node('select');
  select.required=true;
  return fill(select,rows,text);
}

function facts(rows) {
  const list=node('dl');
  for (const [key,value] of rows) list.append(node('dt',key),node('dd',value));
  return list;
}

function amount(value,currency) {
  return new Intl.NumberFormat(undefined,{style:'currency',currency}).format(value);
}

export function installWorkQuotes(studio,host,context,signal) {
  const launch=node('button',title);
  launch.type='button';
  studio.element.querySelector('.binary-studio-tools').append(launch);
  launch.addEventListener('click',open,{signal});

  function open() {
    if (!context.valid() || signal.aborted || studio.element.querySelector('dialog[open]')) return;
    const dialog=node('dialog'),header=node('header'),top=node('div'),status=node('p'),main=node('section');
    dialog.className='binary-studio-staff';
    dialog.setAttribute('aria-label',title);
    status.setAttribute('role','status');
    const close=node('button','Close');
    close.type='button';
    const stop=()=>dialog.close();
    close.onclick=stop;
    top.append(node('h2',title),close);
    header.append(top,status);
    dialog.append(header,main);
    studio.element.append(dialog);
    dialog.showModal();
    signal.addEventListener('abort',stop,{once:true});
    dialog.addEventListener('close',()=>{
      signal.removeEventListener('abort',stop);
      dialog.remove();
      if (!signal.aborted) launch.focus();
    },{once:true});
    const reviewed=new Set();

    async function run(action) {
      if (main.inert || !dialog.open || !context.valid() || signal.aborted) return;
      main.inert=true;
      status.textContent='';
      try { await action(); }
      catch (error) { if (dialog.open) status.textContent=error.message; }
      finally { main.inert=false; }
    }

    function call(action,fields={}) {
      return context.files.request('work-quote-'+action,{resource:'field-service',...fields});
    }

    function button(text,action) {
      const control=node('button',text);
      control.type='button';
      control.onclick=()=>run(action);
      return control;
    }

    function form(text,fields,action) {
      const element=node('form'),submit=node('button',text);
      submit.type='submit';
      element.append(...fields,submit);
      element.onsubmit=event=>{event.preventDefault();void run(action);};
      return element;
    }

    async function projects(resource) {
      const rows=[];
      let after=null;
      do {
        const page=await context.files.request('project-list',{resource,after});
        rows.push(...page.projects);
        after=page.next;
      } while (after && dialog.open && context.valid() && !signal.aborted);
      return rows;
    }

    const back=()=>button('All work quotes',directory);
    const reopen=async id=>detail(await call('details',{quote:id}));
    const returnTo=id=>button('Back to quote',()=>reopen(id));

    function jump(text,app) {
      return button(text,()=>{
        dialog.close();
        host.desktop.launch(app);
      });
    }

    async function directory() {
      const {quotes,businesses}=await call('list');
      main.replaceChildren();
      if (businesses.length) main.append(button('New work quote',()=>start(businesses)));
      for (const quote of quotes) {
        const card=node('article');
        card.append(node('h3',quote.title),node('p',quote.site),button('Open work quote',()=>reopen(quote.id)));
        main.append(card);
      }
      if (!quotes.length) main.append(node('p','No work quotes are assigned to this account.'));
    }

    async function start(businesses) {
      const [service,properties]=await Promise.all([projects('field-service'),projects('property-management')]);
      const business=choice(businesses,row=>row.name),fieldBook=choice(service,row=>row.title),propertyBook=choice(properties,row=>row.title);
      main.replaceChildren(back(),node('h3','Choose the signed work assignment'),
        form('Review visit and property',[field('Property business',business),field('Saved Field Service project',fieldBook),
          field('Saved Property Management project',propertyBook)],async ()=>{
          const selected={business:businesses[business.value].id,fieldProject:service[fieldBook.value].id,
            fieldRevision:service[fieldBook.value].acceptedRevision,propertyProject:properties[propertyBook.value].id,
            propertyRevision:properties[propertyBook.value].acceptedRevision};
          assign(selected,await call('options',selected));
        }));
    }

    function assign(sources,data) {
      const available=data.assignments.filter(item=>item.sites.length);
      const assignment=choice(available,row=>row.title+' · '+row.date+' · '+row.vendor);
      const site=choice([],row=>row.name),payer=choice(data.payers,row=>row.name);
      const syncSite=()=>fill(site,available[assignment.value]?.sites??[],row=>row.name);
      assignment.onchange=syncSite;
      syncSite();
      const target=crypto.randomUUID();
      main.replaceChildren(back(),node('h3','Set the quote recipients'),
        form('Start work quote',[field('Assigned visit',assignment),field('Property on this visit',site),field('Authorized payer',payer)],async ()=>{
          const picked=available[assignment.value];
          const property=picked.sites[site.value];
          detail(await call('start',{target,...sources,assignment:picked.id,
            book:property.book,property:property.property,payer:data.payers[payer.value].id}));
        }));
      if (!available.length) main.append(node('p','Assign an open visit in Team visits and use its saved property.'));
    }

    function detail(quote) {
      const is=role=>quote.roles.includes(role),money=value=>amount(value,quote.currency);
      const pending=quote.offers.some(offer=>!offer.decision);
      const pendingBase=quote.offers.some(offer=>offer.kind==='base'&&!offer.decision);
      main.replaceChildren(back(),node('h3',quote.title),facts([
        ['Property',quote.site.name],['Address',quote.site.addressText],['Service day',quote.day],
        ['Vendor',quote.vendor],['Payer',quote.payer],['Approved amount',money(quote.approvedTotal)],
        ['Signed visit',quote.completion??'Awaiting completion'],
      ]));
      for (const offer of quote.offers) {
        const card=node('article');
        card.append(node('h4',offer.title),node('p',offer.scope),facts([
          ['Work',offer.kind==='base'?'Base quote':'Requested extra'],['Amount',money(offer.amount)],
          ['Payer decision',offer.decision?
            (offer.decision.accepted?'Approved by ':'Declined by ')+offer.decision.by:'Awaiting decision'],
        ]));
        if (offer.pdf) {
          card.append(button('Download original agreement',async ()=>{
            const file=await call('pdf',{offer:offer.id});
            const bytes=Uint8Array.from(atob(file.data),c=>c.charCodeAt(0));
            const proof=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),
              n=>n.toString(16).padStart(2,'0')).join('');
            if (proof!==offer.pdf || proof!==file.sha256) throw Error('The agreement PDF differs from the posted quote.');
            const url=URL.createObjectURL(new Blob([bytes],{type:'application/pdf'}));
            const link=node('a');
            link.href=url;
            link.download=file.name;
            link.click();
            setTimeout(()=>URL.revokeObjectURL(url),10000);
            reviewed.add(offer.id);
            detail(quote);
          }));
        }
        if (is('payer') && !offer.decision) {
          if (!offer.pdf || reviewed.has(offer.id)) {
            const target=crypto.randomUUID();
            const decide=async accepted=>detail(await call('decide',{offer:offer.id,target,proof:offer.digest,accepted}));
            card.append(button('Approve '+money(offer.amount),()=>decide(true)),
              button('Decline '+money(offer.amount),()=>decide(false)));
          } else card.append(node('p','Review the saved agreement before signing this amount.'));
        }
        main.append(card);
      }

      if (!is('vendor')) {
        if (quote.invoice) invoice(quote);
        return;
      }
      if (!quote.baseReady && !pendingBase && !quote.completion) {
        main.append(button('Offer base quote',()=>agreement(quote)));
      }
      if (quote.baseReady && !quote.completion) {
        main.append(button('Request an on-site extra',()=>extra(quote)));
      }
      if (quote.baseReady && quote.completion && !pending && !quote.invoice) {
        main.append(button('Draft final invoice',()=>draft(quote)));
      }
      if (quote.invoice) invoice(quote);
    }

    function invoice(quote) {
      const record=quote.invoice,card=node('article');
      card.append(node('h4','Invoice '+record.number),facts([
        ['Total',amount(record.amount,quote.currency)],['Saved draft',record.draft],
        ['Issued invoice',record.issued??'Awaiting issue in Invoicing'],
      ]));
      for (const row of record.lines) card.append(node('p',row.name+' · '+amount(row.rate,quote.currency)),node('p',row.details));
      if (quote.roles.includes('vendor')) card.append(jump('Open Invoicing','invoicing'));
      main.append(card);
    }

    async function agreement(quote) {
      const rows=await projects('contracts');
      const book=choice(rows,row=>row.title);
      main.replaceChildren(returnTo(quote.id),node('h3','Choose the priced agreement'),
        form('Review agreement options',[field('Saved Contracts project',book)],async ()=>{
          const {id,acceptedRevision}=rows[book.value];
          const source={quote:quote.id,project:id,revision:acceptedRevision};
          const options=await call('contract-options',source);
          const selection=choice(options,row=>row.title+' · '+amount(row.amount,quote.currency)+' · '+row.name);
          const target=crypto.randomUUID();
          main.replaceChildren(returnTo(quote.id),node('h3','Offer the exact agreement'),
            form('Send base quote',[field('Priced agreement and PDF',selection)],async ()=>{
              const {contract,document,digest}=options[selection.value];
              detail(await call('offer',{target,...source,contract,document,proof:digest}));
            }));
          if (!options.length) main.append(node('p','Save an active one-time service agreement with a price, scope and PDF.'));
        }));
      if (!rows.length) main.append(jump('Open Contracts','contracts'));
    }

    function extra(quote) {
      const name=node('input'),scope=node('textarea'),cost=node('input');
      name.required=scope.required=cost.required=true;
      name.maxLength=120;scope.maxLength=500;cost.type='number';cost.min='.01';cost.step='.01';
      const target=crypto.randomUUID();
      main.replaceChildren(returnTo(quote.id),node('h3','Request an on-site extra'),
        form('Send extra for approval',[field('Extra work',name),field('Reason and scope',scope),field('Amount in '+quote.currency,cost)],async ()=>{
          detail(await call('extra',{target,quote:quote.id,title:name.value,scope:scope.value,amount:cost.value}));
        }));
    }

    async function draft(quote) {
      const rows=await projects('invoicing');
      const book=choice(rows,row=>row.title);
      main.replaceChildren(returnTo(quote.id),node('h3','Save the priced work to Invoicing'),
        form('Create invoice draft',[field('Saved Invoicing project',book)],async ()=>{
          const {id,acceptedRevision}=rows[book.value];
          detail(await call('draft',{quote:quote.id,project:id,revision:acceptedRevision}));
        }));
      if (!rows.length) main.append(jump('Open Invoicing','invoicing'));
    }

    void run(directory);
  }
}
