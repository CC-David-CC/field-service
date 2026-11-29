import { localDate, today } from './dates.js';
import { newId } from './ids.js';
import { amountPaid, computeTotals } from './totals.js';

function branchDetails({ name, zone }) {
  if (typeof name !== 'string' || !name.trim() || name.trim().length > 80) {
    throw new Error('Enter a branch name of up to 80 characters.');
  }
  if (typeof zone !== 'string' || (zone !== 'UTC' && !/^[a-z_]+(?:\/[a-z0-9_+.-]+)+$/i.test(zone))) {
    throw new Error('Enter an IANA time zone such as America/Los_Angeles or Asia/Tokyo.');
  }
  try { today(undefined, zone); }
  catch { throw new Error('That time zone is not recognized.'); }
  return { name: name.trim(), zone };
}

export function availableBranchProfile(branches, current, fields) {
  const profile = branchDetails({ ...fields, zone: current?.profile?.zone ?? fields.zone });
  if (branches.some((branch) => branch !== current && branch.profile?.name.toLowerCase() === profile.name.toLowerCase())) {
    throw new Error('A branch with that name already exists.');
  }
  return { id: current?.profile?.id ?? newId(), ...profile };
}

export function branchDocuments(doc) {
  if (!doc) return [{ profile: null, document: null }];
  const nested = doc.branches === undefined ? [] : doc.branches;
  if (!Array.isArray(nested) || (nested.length && !doc.branch)) throw new Error('Invalid Field Service branch list.');
  const ids = new Set();
  const names = new Set();
  function readProfile(value) {
    if (!value || typeof value.id !== 'string' || !value.id || ids.has(value.id)) {
      throw new Error('A branch identifier is missing or duplicated.');
    }
    const profile = branchDetails(value);
    const name = profile.name.toLowerCase();
    if (names.has(name)) throw new Error('A branch name is duplicated.');
    names.add(name);
    ids.add(value.id);
    return { id: value.id, ...profile };
  }
  return [
    { profile: doc.branch === undefined ? null : readProfile(doc.branch), document: doc },
    ...nested.map((entry) => {
      const profile = readProfile(entry?.branch);
      if (!entry.document || entry.document.branches !== undefined || entry.document.branch !== undefined) {
        throw new Error('Invalid nested Field Service branch.');
      }
      return { profile, document: entry.document };
    }),
  ];
}

export function branchSummary(profile, store, { from, to }, now = new Date()) {
  const within = (date) => date && date >= from && date <= to;
  const zone = profile?.zone;
  const currency = store.state.settings.currency;
  const jobs = store.all('jobs').filter(({ archived }) => !archived);
  const payments = store.all('payments').filter(({ voided }) => !voided);
  const endPayments = payments.filter(({ date }) => date && date <= to);
  let scheduled = 0, completed = 0, invoiced = 0, balance = 0;
  for (const job of store.all('jobs')) {
    for (const visit of job.visits ?? []) {
      if (within(visit.date)) scheduled++;
      if (within(localDate(visit.completedAt, zone))) completed++;
    }
  }
  for (const invoice of store.all('invoices')) {
    if (!invoice.sentAt || invoice.badDebt || !invoice.issueDate || invoice.issueDate > to) continue;
    const { total } = computeTotals(invoice, { currency });
    if (within(invoice.issueDate)) invoiced += total;
    balance += Math.max(0, total - amountPaid(invoice.id, endPayments));
  }
  return {
    name: profile?.name ?? 'Default branch',
    zone: zone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
    localDate: today(now, zone),
    jobs: jobs.length, scheduled, completed, currency, invoiced, balance,
    received: payments.filter(({ date }) => within(date)).reduce((sum, { amount }) => sum + (Number(amount) || 0), 0),
    expenses: store.all('expenses').filter(({ date }) => within(date)).reduce((sum, { amount }) => sum + (Number(amount) || 0), 0),
  };
}
