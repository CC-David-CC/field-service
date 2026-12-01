import { it, expect, vi } from 'vitest';
import { fileUrl, projectFile, replaceProjectFiles, saveFile } from '../src/files.js';

it('reuses an attachment URL only within its open project', async () => {
  const path = 'files/jobs/fixture-photo.jpg';
  const photo = new Blob(['synthetic attachment'], {type:'image/jpeg'});
  replaceProjectFiles(new Map([[path, photo]]));
  const att = {path,type:photo.type};
  expect(await projectFile(path).text()).toBe('synthetic attachment');
  const [one, two] = await Promise.all([fileUrl(att), fileUrl(att)]);
  expect(one).toBe(two);
  replaceProjectFiles(new Map());
  await expect(fileUrl(att)).rejects.toThrow('this project');
});

it('keeps the exact original upload even when the browser can decode its image', async () => {
  const decode = vi.fn();
  vi.stubGlobal('createImageBitmap', decode);
  try {
    const original = new File([new Uint8Array([0xff, 0xd8, 0xff])], 'photo.jpg', { type: 'image/jpeg' });
    const files = new Map();
    const ref = await saveFile(original, 'files/jobs', files);
    expect(projectFile(ref.path, files)).toBe(original);
    expect(ref.size).toBe(original.size);
    expect(decode).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
  }
});
