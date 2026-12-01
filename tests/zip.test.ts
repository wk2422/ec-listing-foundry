import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createZip } from '../src/lib/export/zip.js';

test('ZIP 打包器写入本地文件头、中央目录和结束记录', () => {
  const zip = createZip([
    { name: 'manifest.json', data: Buffer.from('{"ok":true}') },
    { name: '01-白底图.png', data: Buffer.from([0x89, 0x50, 0x4e, 0x47]) },
  ]);

  assert.equal(zip.subarray(0, 4).toString('latin1'), 'PK\u0003\u0004');
  assert.equal(zip.subarray(zip.length - 22, zip.length - 18).toString('latin1'), 'PK\u0005\u0006');
  assert.equal(zip.includes(Buffer.from('manifest.json')), true);
  assert.equal(zip.includes(Buffer.from('01-白底图.png')), true);
});

test('ZIP 打包器拒绝非法或重复文件名', () => {
  assert.throws(() => createZip([{ name: '../secret.png', data: Buffer.from('x') }]), /文件名不合法/);
  assert.throws(
    () =>
      createZip([
        { name: 'a.png', data: Buffer.from('a') },
        { name: 'a.png', data: Buffer.from('b') },
      ]),
    /文件名重复/,
  );
});
