import { it, expect } from 'vitest';
import { fileUrl, projectFile, replaceProjectFiles } from '../src/files.js';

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
