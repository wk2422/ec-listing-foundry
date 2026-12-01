import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

export interface StoredImage {
  id: string;
  url: string;
  ext: string;
}

const DATA_URL_RE = /^data:(image\/[a-z0-9.+-]+);base64,(.*)$/;

/** 把 base64 data URL 落盘到本地目录，返回可被静态服务访问的相对 URL。 */
export async function saveDataUrl(dataUrl: string, baseDir: string, publicPrefix: string): Promise<StoredImage> {
  const match = DATA_URL_RE.exec(dataUrl);
  if (!match) throw new Error('不支持的图片数据格式');
  const mime = match[1]!;
  const ext = (mime.split('/')[1] ?? 'png').replace('jpeg', 'jpg').split('+')[0] ?? 'png';
  const buffer = Buffer.from(match[2]!, 'base64');
  if (buffer.length === 0) throw new Error('图片数据为空');

  const id = randomUUID();
  const filename = `${id}.${ext}`;
  await mkdir(baseDir, { recursive: true });
  await writeFile(path.join(baseDir, filename), buffer);

  return { id, url: `${publicPrefix}/${filename}`, ext };
}
