/** Store attachments in the open WebOS project. */
import { app } from './app.js';
import { newId } from './core/ids.js';

const MAX_EDGE = 2000;
const MAX_BYTES = 25 * 1024 * 1024;
let memory = new Map(); // demo: path -> Blob
const urlCache = new Map(); // path -> object URL
const loading = new Map(); // path -> promise of an object URL

// Types every browser can show. HEIC is converted to JPEG on upload where the
// browser can decode it, and otherwise kept as a plain file.
export function isImage(type) {
  return /^image\/(png|jpe?g|webp|gif|avif)$/i.test(type || '');
}

/** Resize large raster images; returns a Blob (or the original file). */
export async function shrinkImage(file) {
  if (!/^image\/(png|jpe?g|webp|heic|heif)$/i.test(file.type) || typeof createImageBitmap !== 'function') return file;
  const heic = /heic|heif/i.test(file.type);
  try {
    const bmp = await createImageBitmap(file);
    const scale = Math.min(1, MAX_EDGE / Math.max(bmp.width, bmp.height));
    if (scale === 1 && file.size < 1.5 * 1024 * 1024 && !heic) {
      bmp.close?.();
      return file;
    }
    const w = Math.round(bmp.width * scale);
    const h = Math.round(bmp.height * scale);
    const canvas = typeof OffscreenCanvas === 'function' ? new OffscreenCanvas(w, h) : Object.assign(document.createElement('canvas'), { width: w, height: h });
    const ctx = canvas.getContext('2d');
    ctx.drawImage(bmp, 0, 0, w, h);
    bmp.close?.();
    const type = file.type === 'image/png' ? 'image/png' : 'image/jpeg';
    const blob = canvas.convertToBlob ? await canvas.convertToBlob({ type, quality: 0.85 }) : await new Promise((r) => canvas.toBlob(r, type, 0.85));
    return blob && (heic || blob.size < file.size) ? blob : file;
  } catch {
    return file;
  }
}

function safeName(name) {
  // No ".." anywhere: the team server refuses any path containing it.
  return String(name || 'file').replace(/[^\w.\- ]+/g, '_').replace(/\.{2,}/g, '.').slice(-80) || 'file';
}

/** Upload one File; resolves the attachment reference. */
export function currentProjectFiles() {
  return memory;
}

export async function saveFile(file, folder = 'files', files = memory) {
  // Checked after shrinking: a 40 MB phone photo becomes a few hundred KB.
  const blob = await shrinkImage(file);
  if (blob.size > MAX_BYTES) throw new Error(`${file.name} is larger than 25 MB.`);
  const id = newId();
  const name = safeName(file.name);
  const path = `${folder}/${id}-${name}`;
  files.set(path, blob);
  return { id, name: file.name, type: blob.type || file.type, size: blob.size, path, createdAt: new Date().toISOString() };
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
