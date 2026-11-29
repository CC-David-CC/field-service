import { expect, it } from 'vitest';
import { branchDocuments, branchSummary } from '../src/core/branches.js';
import { setMoneyDefaults } from '../src/core/money.js';

it('counts completion on each local day and calculates in the branch currency', () => {
  setMoneyDefaults({ currency: 'USD' });
  const now = new Date('2026-11-30T00:30:00Z');
  const data = (currency, date) => {
    const rows = {
      jobs: [{ visits: [{ date, completedAt: now.toISOString() }] }],
      invoices: [{ id: 'invoice', issueDate: date, sentAt: now.toISOString(),
        items: [{ qty: 1.5, unitPrice: 12500 }] }],
      payments: [{ invoiceId: 'invoice', amount: 2500, date }, { amount: 1000, date }],
      expenses: [{ amount: 1500, date }],
    };
    return { all: (name) => rows[name], state: { settings: { currency } } };
  };
  const range = { from: '2026-11-29', to: '2026-11-30' };
  const west = { zone: 'America/Los_Angeles', name: 'West' };
  const tokyo = { zone: 'Asia/Tokyo', name: 'Tokyo' };
  expect(branchSummary(west, data('USD', '2026-11-29'), range, now))
    .toMatchObject({ localDate: '2026-11-29', completed: 1, scheduled: 1, invoiced: 18750, balance: 16250,
      received: 3500, expenses: 1500 });
  expect(branchSummary(tokyo, data('JPY', '2026-11-30'), range, now))
    .toMatchObject({ localDate: '2026-11-30', completed: 1, scheduled: 1, invoiced: 18800, balance: 16300 });
  expect(branchSummary(tokyo, data('JPY', '2026-11-30'), { from: '2026-11-29', to: '2026-11-29' }, now)
    .completed).toBe(0);
});

it('rejects duplicate branches before loading their records', () => {
  const branch = { id: 'west', name: 'West', zone: 'America/Los_Angeles' };
  expect(() => branchDocuments({ branch, branches: [{ branch, document: {} }] })).toThrow(/duplicated/);
});
