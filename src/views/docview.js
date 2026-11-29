/**
 * The client-facing document (quote or invoice) as it appears on screen and
 * on paper, plus print and text helpers.
 */
import { h } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { app, lookup } from '../app.js';
import { clientName, formatAddress, primaryEmail, primaryPhone } from '../core/format.js';
import { formatDate } from '../core/dates.js';
import { computeTotals } from '../core/totals.js';
import { amountPaid } from '../core/totals.js';
import { lineItemsTable, totalsBlock, money } from './common.js';
import { PAYMENT_TERMS } from '../core/settings.js';

const NOUN = { quotes: 'Quote', invoices: 'Invoice' };

/** Paper-like rendering of a quote or invoice. */
export function documentSheet(coll, doc, { forPrint = false } = {}) {
  const s = app.settings();
  const client = lookup.client(doc.clientId);
  const property = client ? lookup.property(client, doc.propertyId) : null;
  const billing = client?.billingSame === false && client.billing?.street1 ? client.billing : property;
  const payments = app.store.all('payments');
  const paid = coll === 'invoices' ? amountPaid(doc.id, payments) : null;
  const meta =
    coll === 'quotes'
      ? [
          ['Quote', `#${doc.number}`],
          ['Created', formatDate(app.localDate(doc.createdAt))],
          doc.validUntil ? ['Valid until', formatDate(doc.validUntil)] : null,
        ]
      : [
          ['Invoice', `#${doc.number}`],
          ['Issued', formatDate(doc.issueDate)],
          ['Due', doc.terms === 'receipt' ? 'Upon receipt' : formatDate(doc.dueDate)],
          ['Terms', PAYMENT_TERMS.find((t) => t.id === doc.terms)?.label || ''],
        ];

  return h(
    `article.doc-sheet${forPrint ? '.print' : ''}`,
    { 'aria-label': `${NOUN[coll]} ${doc.number}` },
    h(
      'header.sheet-head',
      h(
        'div.sheet-company',
        h('div.sheet-company-name', s.company.name || 'Your business'),
        h('div.sheet-small', [s.company.address, s.company.phone, s.company.email, s.company.website].filter(Boolean).join('\n')),
      ),
      h('div.sheet-title', h('div.sheet-kind', NOUN[coll]), h('dl.sheet-meta', meta.filter(Boolean).map(([k, v]) => [h('dt', k), h('dd', v)]))),
    ),
    h(
      'section.sheet-parties',
      h('div', h('div.sheet-label', coll === 'quotes' ? 'Prepared for' : 'Bill to'), h('div.sheet-strong', clientName(client)), h('div.sheet-small', [formatAddress(billing, { multiline: true }), primaryPhone(client), primaryEmail(client)].filter(Boolean).join('\n'))),
      property && property !== billing ? h('div', h('div.sheet-label', 'Service address'), h('div.sheet-small', formatAddress(property, { multiline: true }))) : null,
    ),
    doc.title || doc.subject ? h('h2.sheet-subject', doc.title || doc.subject) : null,
    lineItemsTable(doc.items, { showCost: false }),
    h('div.sheet-totals', totalsBlock(doc, { showDeposit: coll === 'quotes', paid })),
    doc.message ? h('section.sheet-note', h('div.sheet-label', 'Message'), h('p.message-block', doc.message)) : null,
    doc.disclaimer ? h('section.sheet-note', h('div.sheet-label', coll === 'quotes' ? 'Terms' : 'Notes'), h('p.message-block.sheet-small', doc.disclaimer)) : null,
    coll === 'quotes' && forPrint
      ? h('section.sheet-sign', h('div', h('div.sheet-line'), h('div.sheet-label', 'Client signature')), h('div', h('div.sheet-line'), h('div.sheet-label', 'Date')))
      : null,
  );
}

/** Print (or save as PDF from the print dialog). */
export function printDocument(coll, doc) {
  let root = document.getElementById('print-root');
  if (!root) {
    root = h('div#print-root', { 'aria-hidden': 'true' });
    document.body.append(root);
  }
  root.replaceChildren(documentSheet(coll, doc, { forPrint: true }));
  // Print only the document (a browser Print elsewhere prints the page).
  document.body.classList.add('printing-doc');
  const prevTitle = document.title;
  document.title = `${NOUN[coll]} ${doc.number} · ${clientName(lookup.client(doc.clientId))}`;
  const cleanup = () => {
    document.title = prevTitle;
    root.replaceChildren();
    document.body.classList.remove('printing-doc');
    window.removeEventListener('afterprint', cleanup);
  };
  window.addEventListener('afterprint', cleanup);
  window.print();
}

/** Plain-text summary used for email bodies and the clipboard. */
export function documentText(coll, doc) {
  const s = app.settings();
  const client = lookup.client(doc.clientId);
  const t = computeTotals(doc);
  const lines = [];
  const first = client?.firstName || clientName(client);
  lines.push(`Hi ${first},`, '');
  if (doc.message) lines.push(doc.message, '');
  lines.push(`${NOUN[coll]} #${doc.number}${doc.title || doc.subject ? `: ${doc.title || doc.subject}` : ''}`);
  for (const it of (doc.items || []).filter((i) => !i.optional || i.selected)) lines.push(`  ${it.name || 'Untitled item'} x ${it.qty}: ${money(Math.round(it.qty * it.unitPrice))}`);
  const optional = (doc.items || []).filter((i) => i.optional && !i.selected);
  if (optional.length) {
    lines.push('', 'Optional add-ons:');
    for (const it of optional) lines.push(`  ${it.name || 'Untitled item'}: ${money(Math.round(it.qty * it.unitPrice))}`);
  }
  lines.push('');
  if (t.discount) lines.push(`Discount: -${money(t.discount)}`);
  if (t.tax) lines.push(`Tax: ${money(t.tax)}`);
  lines.push(`Total: ${money(t.total)}`);
  if (coll === 'quotes' && t.deposit) lines.push(`Required deposit: ${money(t.deposit)}`);
  if (coll === 'invoices') {
    const paid = amountPaid(doc.id, app.store.all('payments'));
    if (paid) lines.push(`Paid: ${money(paid)}`, `Balance due: ${money(Math.max(0, t.total - paid))}`);
    if (doc.dueDate) lines.push(`Due: ${doc.terms === 'receipt' ? 'upon receipt' : formatDate(doc.dueDate)}`);
  }
  lines.push('', 'Thank you,', s.company.name || '');
  if (s.company.phone) lines.push(s.company.phone);
  return lines.join('\n');
}

/** Timeline entries from a record's timestamps. */
export function timeline(entries) {
  const list = entries.filter((e) => e && e.at).sort((a, b) => (b.at || '').localeCompare(a.at || ''));
  if (!list.length) return null;
  const clock = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit', timeZone: app.branch?.zone });
  return h(
    'ol.timeline',
    list.map((e) => {
      const day = formatDate(app.localDate(e.at));
      const when = e.at.length > 10 ? `${day}, ${clock.format(new Date(e.at))}` : day;
      return h(
        'li',
        h(`span.tl-icon${e.tone ? '.' + e.tone : ''}`, icon(e.icon || 'circle-dot', 14)),
        h('div', h('div.tl-title', e.label), h('div.tl-when', when)),
      );
    }),
  );
}
