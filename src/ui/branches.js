import { app } from '../app.js';
import { downloadText, toCSV } from '../core/csv.js';
import { addDays } from '../core/dates.js';
import { formatMoney } from '../core/money.js';
import { CURRENCIES } from '../core/settings.js';
import { h } from './dom.js';
import { openDialog } from './dialog.js';

export function branchTools(branches, active, { canLeave, switchBranch, saveBranch, report }) {
  const index = String(branches.indexOf(active));
  const picker = h('select.select', { 'aria-label': 'Field Service branch' },
    branches.map((branch, i) => h('option', { value: String(i) }, branch.profile?.name ?? 'Default register')));
  picker.value = index;
  picker.addEventListener('change', async () => {
    const target = branches[Number(picker.value)];
    picker.value = index;
    if (target && target !== active && await canLeave()) switchBranch(target);
  });
  async function chooseEditor(existing) {
    if (await canLeave()) openBranchEditor(existing, active, saveBranch);
  }
  return h('div.branch-toolbar', { 'aria-label': 'Field Service branches' },
    picker,
    active.profile ? h('span.subtle.small', `${active.profile.zone} · ${active.store.state.settings.currency}`) : null,
    h('button.btn.sm', { type: 'button', onClick: () => chooseEditor(active) },
      active.profile ? 'Rename branch' : 'Name branch'),
    branches[0].profile
      ? h('button.btn.sm', { type: 'button', onClick: () => chooseEditor(null) }, 'Add branch') : null,
    branches.length > 1
      ? h('button.btn.sm', { type: 'button', onClick: () => openBranchReport(report) }, 'Branch report') : null,
  );
}

function field(label, control) {
  return h('label.branch-field', h('span', label), control);
}

function openBranchEditor(existing, active, saveBranch) {
  const profile = existing?.profile;
  const name = h('input.input', { name: 'branch-name', type: 'text', maxlength: 80, value: profile?.name ?? '' });
  const zone = h('input.input', {
    name: 'branch-zone', type: 'text', readonly: Boolean(profile),
    value: profile?.zone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
  });
  const currentCurrency = active.store.state.settings.currency;
  const currency = h('select.select', { name: 'branch-currency' },
    CURRENCIES.map((code) => h('option', { value: code }, code)));
  currency.value = CURRENCIES.includes(currentCurrency) ? currentCurrency : 'USD';
  const error = h('p.notice.warning', { role: 'alert', hidden: true });
  const save = h('button.btn.primary', { type: 'button' }, 'Save branch');
  const { close } = openDialog({
    title: profile ? 'Rename branch' : existing ? 'Name the default branch' : 'Add branch',
    body: h('div.stack', field('Branch name', name), field('Time zone', zone),
      existing ? h('p.subtle', `Branch currency: ${currentCurrency}.`) : field('Currency', currency),
      profile ? null : h('p.subtle', 'The branch calendar and currency stay fixed after setup.'), error),
    footer: save,
  });
  save.addEventListener('click', async () => {
    save.disabled = true;
    try {
      await saveBranch(existing, { name: name.value, zone: zone.value, currency: currency.value });
      close();
    } catch (failure) {
      error.hidden = false;
      error.textContent = failure.message;
      save.disabled = false;
    }
  });
}

function openBranchReport(report) {
  const today = app.today();
  const from = h('input.input', { type: 'date', value: addDays(today, -29), 'aria-label': 'From' });
  const to = h('input.input', { type: 'date', value: today, 'aria-label': 'Until' });
  const view = h('div.branch-report-table');
  const exportButton = h('button.btn.primary', { type: 'button', disabled: true }, 'Download branch CSV');
  const columns = ['Branch', 'Time zone', 'Local date', 'Jobs', 'Scheduled visits', 'Completed visits',
    'Currency', 'Invoiced', 'Payments recorded', 'Expenses', 'Outstanding through end'];
  let rows = [];
  const values = (row, money) => [row.name, row.zone, row.localDate, row.jobs, row.scheduled, row.completed, row.currency,
    ...[row.invoiced, row.received, row.expenses, row.balance].map((amount) => money(amount, row.currency))];
  function render() {
    exportButton.disabled = true;
    const range = { from: from.value, to: to.value };
    if (!range.from || !range.to || range.to < range.from) {
      view.textContent = 'Choose the start and end dates.';
      return;
    }
    try {
      rows = report(range);
      view.replaceChildren(h('table',
        h('thead', h('tr', columns.map((column) => h('th', { scope: 'col' }, column)))),
        h('tbody', rows.map((row) => {
          const [name, ...cells] = values(row, formatMoney);
          return h('tr', h('th', { scope: 'row' }, name), cells.map((cell) => h('td', String(cell))));
        })),
      ));
      exportButton.disabled = false;
    } catch (failure) {
      view.textContent = failure.message;
    }
  }
  from.addEventListener('change', render);
  to.addEventListener('change', render);
  exportButton.addEventListener('click', () => downloadText(
    `field-service-branches-${from.value}_${to.value}.csv`,
    toCSV([['From', 'Until', ...columns],
      ...rows.map((row) => [from.value, to.value, ...values(row, (amount) => (amount / 100).toFixed(2))])]),
  ));
  render();
  openDialog({
    title: 'Branch report', size: 'wide',
    body: h('div.stack',
      h('p', 'Dates apply in each branch’s calendar. Jobs show the current count. Payments include unapplied amounts. Each branch keeps its own currency.'),
      h('div.row.gap-4', field('From', from), field('Until', to)), view),
    footer: exportButton,
  });
}
