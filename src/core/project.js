import { validateBackup } from './backup.js';
import { COLLECTIONS } from './store.js';

export function validateProjectBackup(backup) {
  const problem = validateBackup(backup);
  if (problem || backup.version !== 1) throw new Error(problem || 'Invalid Field Service backup version.');
  const { collections } = backup;
  const currency = backup.settings?.currency;
  if (currency !== undefined && (typeof currency !== 'string' || !/^[A-Z]{3}$/.test(currency))) {
    throw new Error('Invalid Field Service currency.');
  }
  for (const name of COLLECTIONS) {
    const rows = collections[name];
    if (!Array.isArray(rows) || rows.some(({ id }) => !id) || new Set(rows.map(({ id }) => id)).size !== rows.length) {
      throw new Error(`Invalid record identifiers in ${name}.`);
    }
  }

  const clients = new Set(collections.clients.map(({ id }) => id));
  const invoices = new Map(collections.invoices.map((invoice) => [invoice.id, invoice]));
  const jobs = new Set(collections.jobs.map(({ id }) => id));
  for (const name of ['jobs', 'invoices', 'payments']) {
    if (collections[name].some(({ clientId }) => !clients.has(clientId))) {
      throw new Error(`A record in ${name} refers to a missing client.`);
    }
  }
  for (const invoice of invoices.values()) {
    for (const refs of [invoice.jobIds, invoice.visitIds]) {
      if (refs != null && (!Array.isArray(refs) || refs.some((id) => typeof id !== 'string' || !id) ||
          new Set(refs).size !== refs.length)) throw new Error('Invalid invoice job or visit references.');
    }
  }
  for (const job of collections.jobs) {
    if (!Array.isArray(job.visits) || job.visits.some((visit) => typeof visit?.id !== 'string' || !visit.id) ||
        new Set(job.visits.map(({ id }) => id)).size !== job.visits.length) throw new Error('Invalid job visits.');
    for (const visit of job.visits) {
      if (!visit.invoiceId) continue;
      const invoice = invoices.get(visit.invoiceId);
      if (!invoice?.jobIds?.includes(job.id) || !invoice.visitIds?.includes(visit.id)) {
        throw new Error('A visit has a missing or unrelated invoice.');
      }
    }
  }
  for (const { jobId } of collections.quotes) {
    if (jobId && !jobs.has(jobId)) throw new Error('A quote refers to a missing job.');
  }
  for (const payment of collections.payments) {
    if (!payment.invoiceId) continue; // Payments survive as unapplied when an invoice is removed.
    const invoice = invoices.get(payment.invoiceId);
    if (!invoice || invoice.clientId !== payment.clientId) {
      throw new Error('A payment refers to a missing invoice or a different client.');
    }
  }
}
