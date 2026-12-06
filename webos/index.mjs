import {createAppProjectStore, mountBinaryStudio} from './binary-studio.mjs';
import manifest from './app.json' with {type:'json'};

const projectStore = createAppProjectStore({resource:manifest.id, name:manifest.name, maxBytes:128 * 1024 * 1024});

export function mount(host) {
  const target = host.w.recordContext;
  const view = mountBinaryStudio(host, {
    name:manifest.name, extension:manifest.extension, openExtensions:[manifest.extension],
    browserSession:true, scopedStorage:true, projectStore, branchApp:manifest.id,
    managedRecord:target?.project ? target : undefined,
  });
  if (host.session().public.kind !== 'registered') return view;
  const controller = new AbortController();
  const dispose = view.dispose;
  view.dispose = () => { controller.abort(); dispose(); };
  view.ready.then(async () => {
    const context = await host.storage.workspaceFileContext();
    if (!context.valid() || controller.signal.aborted) return;
    const {installProcurementTenders} = await import('./procurement-tenders.mjs');
    installProcurementTenders(view,context,controller.signal,manifest.id);
    const {installSharedServices} = await import('./shared-services.mjs');
    installSharedServices(view,context,controller.signal,manifest.id);
    const {installUtilityMetering} = await import('./utility-metering.mjs');
    const metering = installUtilityMetering(view, context, controller.signal, host, false);
    const {installPublicWorks} = await import('./public-works.mjs');
    const publicWorks = installPublicWorks(view, context, controller.signal, host, false);
    const {installResidentRepairs} = await import('./resident-repairs.mjs');
    installResidentRepairs(view, context, controller.signal, 'field');
    const {installVacantProperty} = await import('./vacant-property.mjs');
    const vacancy = installVacantProperty(view, context, controller.signal, false);
    const {installEquipmentService} = await import('./equipment-service.mjs');
    const equipment = installEquipmentService(view, context, controller.signal, false);
    const {installWarrantyCallbacks} = await import('./warranty-callbacks.mjs');
    const warranty = installWarrantyCallbacks(view, context, controller.signal, 'field');
    const [{installWorkVisits},{installFirstClientVisits},{installWorkQuotes}] = await Promise.all([
      import('./native/work-visits.mjs'),import('./native/first-client-visits.mjs'),import('./native/work-quotes.mjs'),
    ]);
    if (!context.valid() || controller.signal.aborted) return;
    let restoration;
    if (context.valid() && !controller.signal.aborted && host.desktop.appAvailable?.('turnover')) {
      const launchTurnover = () => host.desktop.launch('turnover');
      const cleaning = document.createElement('button');
      cleaning.type = 'button';
      cleaning.textContent = 'Contract cleaning review';
      cleaning.addEventListener('click', launchTurnover, {signal:controller.signal});
      view.element.querySelector('.binary-studio-tools').append(cleaning);
      restoration = {
        list:() => context.files.request('restoration-list',{resource:'turnover'}),
        open:launchTurnover,
      };
    }
    installFirstClientVisits(view,context,controller.signal);
    installWorkQuotes(view,host,context,controller.signal);
    const {installVendorBillReview} = await import('./vendor-bill-review.mjs');
    installVendorBillReview(view,context,controller.signal,manifest.id);
    const {installVanStock} = await import('./van-stock.mjs');
    if (!context.valid() || controller.signal.aborted) return;
    installVanStock(view,context,controller.signal,true);
    installWorkVisits(view, context, controller.signal, {vacancy,restoration,equipment,warranty,metering,publicWorks,
      preferredAssignment:target?.project ? undefined : target?.assignment});
  }).catch(error => {
    if (!controller.signal.aborted && ![403,404].includes(error.status)) console.warn('Field Service team controls unavailable.', error.message);
  });
  return view;
}
