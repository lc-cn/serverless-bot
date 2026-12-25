import { safeFetch } from '@/lib/net/safe-fetch';

const MAX_BYTES = 1.5 * 1024 * 1024;
const TIMEOUT_MS = 15_000;

function decode(bytes: Uint8Array, contentType: string): string {
  // 很多中文网页是 GBK，编码写在响应头或网页开头
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, 2048));
  const charset = /charset\s*=\s*["']?([\w-]+)/i.exec(contentType)?.[1] ?? /<meta[^>]+charset\s*=\s*["']?([\w-]+)/i.exec(head)?.[1];
  try {
    return new TextDecoder(charset ?? 'utf-8').decode(bytes);
  } catch {
    return new TextDecoder().decode(bytes);
  }
}

/** 读取公开网页；不是文字网页、太大、超时或打不开时抛错 */
export async function readPage(url: string): Promise<{ text: string; html: boolean }> {
  const response = await safeFetch(url, {
    headers: { Accept: 'text/html,text/plain;q=0.9', 'User-Agent': 'Mozilla/5.0 (compatible; serverless-bot)' },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const type = response.headers.get('content-type') ?? 'text/html';
  const html = /^(text\/html|application\/xhtml\+xml)/i.test(type);
  if (!response.ok || !(html || /^text\/(plain|markdown)/i.test(type))) {
    await response.body?.cancel();
    throw new Error(`HTTP ${response.status} ${type}`);
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of (response.body ?? []) as unknown as AsyncIterable<Uint8Array>) {
    size += chunk.byteLength;
    if (size > MAX_BYTES) throw new Error('网页超过 1.5 MB');
    chunks.push(chunk);
  }
  return { text: decode(Buffer.concat(chunks), type).replace(/[\0-\x08\x0b\x0c\x0e-\x1f]+/g, ''), html };
}
