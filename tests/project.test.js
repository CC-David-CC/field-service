import { expect, it } from 'vitest';
import { validateProjectBackup } from '../src/core/project.js';
import { COLLECTIONS } from '../src/core/store.js';
import { buildSampleData } from '../src/core/sample.js';

function projectBackup() {
  const collections = Object.fromEntries(COLLECTIONS.map((collection) => [collection, []]));
  collections.clients.push({ id: 'client' }, { id: 'other' });
  collections.quotes.push({ id: 'quote', jobId: 'job' });
  collections.jobs.push({ id: 'job', clientId: 'client', visits: [{ id: 'visit', invoiceId: 'invoice' }] });
  collections.invoices.push({ id: 'invoice', clientId: 'client', jobIds: ['job'], visitIds: ['visit'] });
  collections.payments.push({ id: 'paid', clientId: 'client', invoiceId: 'invoice' });
  return { format: 'field-service-backup', version: 1, collections };
}

it('rejects unrelated payments and an invoice missing its billed visit', () => {
  const doc = projectBackup();
  expect(() => validateProjectBackup(doc)).not.toThrow();
  doc.collections.payments[0].clientId = 'other';
  expect(() => validateProjectBackup(doc)).toThrow(/different client/);
  doc.collections.payments[0].clientId = 'client';
  doc.collections.invoices[0].visitIds = [];
  expect(() => validateProjectBackup(doc)).toThrow(/unrelated invoice/);
});

it('keeps a payment unapplied after removal of its invoice and preserves billed snapshots', () => {
  const doc = projectBackup();
  doc.collections.jobs[0].visits = [];
  expect(() => validateProjectBackup(doc)).not.toThrow();
  doc.collections.invoices = [];
  doc.collections.payments[0].invoiceId = null;
  expect(() => validateProjectBackup(doc)).not.toThrow();
});

it('reopens the generated sample across jobs, visits, invoices and payments', () => {
  expect(() => validateProjectBackup({ format: 'field-service-backup', version: 1,
    ...buildSampleData('2026-11-29') })).not.toThrow();
});
