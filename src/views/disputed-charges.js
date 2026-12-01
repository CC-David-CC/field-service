import { newId } from '../core/ids.js';
import { parseMoney } from '../core/money.js';
import { field, textInput, textarea } from '../ui/components.js';
import { openDialog } from '../ui/dialog.js';
import { h } from '../ui/dom.js';
import { toast } from '../ui/toast.js';
import { money } from './common.js';

export function disputedChargesCard(store, job) {
  const charges = job.extraCharges || [];
  return h('section.card',
    h('div.card-head', h('h2.grow', 'Disputed charges'),
      h('button.btn.sm', {type:'button', onClick:record}, 'Record disputed charge')),
    h('div.card-body.stack',
      charges.length ? h('ul.list', charges.map(charge => h('li',
        h('div.row', h('strong.grow', charge.title), h('span.money', money(charge.amount))),
        h('p', charge.reason),
        charge.evidence ? h('p.subtle', 'Evidence · ' +
          ((job.attachments || []).find(file => file.path === charge.evidence)?.name ?? 'Attachment unavailable')) : null,
        charge.withdrawal ? h('p', 'Withdrawn · ' + charge.withdrawal)
          : h('button.btn.sm', {type:'button', onClick:() => withdraw(charge)}, 'Withdraw charge'))))
        : h('p.subtle', 'Disputed charges stay outside the invoice.')));

  function record() {
    const title = textInput({required:true, maxlength:120});
    const amount = textInput({required:true, inputmode:'decimal'});
    const reason = textarea({required:true, maxlength:500, rows:3});
    const evidence = h('select.input', h('option', {value:''}, 'No attachment'),
      (job.attachments || []).map(file => h('option', {value:file.path}, file.name)));
    edit('Record disputed charge', [field('Charge',title),field('Amount',amount),
      field('Reason for dispute',reason),field('Supporting attachment',evidence)], () => {
      const cents = parseMoney(amount.value);
      if (!title.value.trim()) return invalid(title, 'Enter a charge description.');
      if (!Number.isSafeInteger(cents) || cents <= 0) return invalid(amount, 'Enter an exact positive amount.');
      if (!reason.value.trim()) return invalid(reason, 'Enter the reason for the dispute.');
      const current = store.get('jobs',job.id);
      if (!current) return false;
      if (evidence.value && !current.attachments?.some(file => file.path === evidence.value)) {
        return invalid(evidence, 'Choose an attachment still on this job.');
      }
      store.patch('jobs', job.id, current => {
        const charge = {id:newId(), title:title.value.trim(), amount:cents, reason:reason.value.trim()};
        if (evidence.value) charge.evidence = evidence.value;
        return {...current, extraCharges:[...(current.extraCharges || []), charge]};
      });
      toast('Dispute recorded. Save the project before withdrawing the charge.');
      return true;
    });
  }

  function withdraw(charge) {
    const reason = textarea({required:true, maxlength:500, rows:3});
    edit('Withdraw disputed charge', [h('p', charge.title + ' · ' + money(charge.amount)),field('Reason for withdrawal',reason)], () => {
      if (!reason.value.trim()) return invalid(reason, 'Enter the reason for withdrawal.');
      store.patch('jobs', job.id, current => ({
        ...current, extraCharges:current.extraCharges.map(value => value.id === charge.id && !value.withdrawal
          ? {...value, withdrawal:reason.value.trim()} : value),
      }));
      toast('Disputed charge withdrawn');
      return true;
    });
  }
}

function invalid(control, message) {
  control.setAttribute('aria-invalid','true');
  control.focus();
  toast(message,{type:'error'});
  return false;
}

function edit(title, fields, save) {
  openDialog({
    title,
    body:h('div.stack', fields),
    footer:({close}) => [
      h('button.btn', {type:'button',onClick:close}, 'Cancel'),
      h('button.btn.primary', {type:'button',onClick:() => { if (save()) close(); }}, title),
    ],
  });
}
