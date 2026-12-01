/** Store attachments in the open WebOS project. */
import { app } from './app.js';
import { newId } from './core/ids.js';

const MAX_BYTES = 25 * 1024 * 1024;
let memory = new Map();
const urlCache = new Map(); // path -> object URL
const loading = new Map(); // path -> promise of an object URL

export function isImage(type) {
  return /^image\/(png|jpe?g|webp|gif|avif)$/i.test(type || '');
}

function safeName(name) {
  // Keep portable attachment paths safe across project imports.
  return String(name || 'file').replace(/[^\w.\- ]+/g, '_').replace(/\.{2,}/g, '.').slice(-80) || 'file';
}

/** Upload one File; resolves the attachment reference. */
export function currentProjectFiles() {
  return memory;
}

export async function saveFile(file, folder = 'files', files = memory) {
  if (file.size > MAX_BYTES) throw new Error(`${file.name} is larger than 25 MB.`);
  const id = newId();
  const name = safeName(file.name);
  const path = `${folder}/${id}-${name}`;
  files.set(path, file);
  return { id, name: file.name, type: file.type, size: file.size, path, createdAt: new Date().toISOString() };
}

/** Object URL for viewing an attachment. Cached for the session. */
export async function fileUrl(att) {
  if (urlCache.has(att.path)) return urlCache.get(att.path);
  // A thumbnail redrawn, or opened, while it is still downloading shares
  // that download instead of starting another.
  if (!loading.has(att.path)) {
    const load = loadUrl(att).finally(() => { if (loading.get(att.path) === load) loading.delete(att.path); });
    loading.set(att.path, load);
  }
  return loading.get(att.path);
}

async function loadUrl(att) {
  let blob = memory.get(att.path);
  if (!blob) throw new Error('File not available in this project');
  if (att.type && blob.type !== att.type) blob = new Blob([blob], { type: att.type });
  const url = URL.createObjectURL(blob);
  urlCache.set(att.path, url);
  return url;
}

export async function deleteFile(att, files = memory) {
  files.delete(att.path);
  if (files !== memory) return;
  const url = urlCache.get(att.path);
  if (url) URL.revokeObjectURL(url);
  urlCache.delete(att.path);

}

/**
 * Delete the files attached to records that were deleted, except any still
 * attached elsewhere (copies made by older versions shared their files).
 * Never throws.
 */
export function deleteAttachments(records, { store = app.store, files = memory } = {}) {
  const inUse = filesInUse(store);
  for (const rec of records) for (const att of rec?.attachments || []) if (!inUse.has(att.path)) deleteFile(att, files).catch(() => {});
}

/** Paths of every file a record still points to. */
export function filesInUse(store = app.store) {
  const inUse = new Set();
  for (const coll of ['clients', 'requests', 'quotes', 'jobs', 'invoices']) for (const r of store.all(coll)) for (const a of r.attachments || []) inUse.add(a.path);
  for (const x of store.all('expenses')) if (x.receipt) inUse.add(x.receipt.path);
  return inUse;
}

export function formatBytes(n) {
  if (!n) return '0 B';
  const u = ['B', 'KB', 'MB', 'GB'];
  const i = Math.min(u.length - 1, Math.floor(Math.log(n) / Math.log(1024)));
  return `${(n / 1024 ** i).toFixed(i ? 1 : 0)} ${u[i]}`;
}

export function replaceProjectFiles(files) {
  for(const url of urlCache.values()) URL.revokeObjectURL(url);
  urlCache.clear();
  loading.clear();
  memory = files;
}
export function projectFile(path, files = memory) { return files.get(path); }
