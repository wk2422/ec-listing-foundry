import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { saveDataUrl } from '../src/lib/storage/local.js';

test('saveDataUrl 落盘并返回可访问 URL', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ecom-storage-'));
  try {
    const stored = await saveDataUrl('data:image/png;base64,aGVsbG8=', dir, '/uploads');
    assert.equal(stored.ext, 'png');
    assert.match(stored.url, /^\/uploads\/[a-f0-9-]+\.png$/);

    const filePath = path.join(dir, `${stored.id}.png`);
    const content = await readFile(filePath);
    assert.equal(content.toString('utf8'), 'hello');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('saveDataUrl 拒绝非法数据', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ecom-storage-'));
  try {
    await assert.rejects(() => saveDataUrl('not-a-data-url', dir, '/uploads'), /不支持/);
    await assert.rejects(() => saveDataUrl('data:image/png;base64,', dir, '/uploads'), /为空/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('saveDataUrl 规范化复合 MIME 扩展名（svg+xml → svg）', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ecom-storage-'));
  try {
    const stored = await saveDataUrl('data:image/svg+xml;base64,PHN2Zy8+', dir, '/uploads');
    assert.equal(stored.ext, 'svg');
    assert.match(stored.url, /\.svg$/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
