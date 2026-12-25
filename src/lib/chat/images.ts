import type { Bot } from '@/core/bot';
import { getKvRedis } from '@/lib/data-layer';
import { safeFetch } from '@/lib/net/safe-fetch';
import { wechatMpPassiveReplyStorage } from '@/lib/runtime/wechat-mp-passive-context';
import type { LlmImage } from '@/llm/types';
import type { BotEvent, MessageEvent } from '@/types';
import { resolveChatMemoryPeer } from './chat-memory-peer';

/** 一次回答最多看几张；几张加起来不超过这么大 */
const MAX_IMAGES = 3;
const MAX_BYTES = 4 * 1024 * 1024;
const TIMEOUT_MS = 10_000;
/** 公众号随响应回复时，时间要留给模型 */
const PASSIVE_TIMEOUT_MS = 2_500;
/** 发完图再问一句，这段时间里都知道问的是哪张 */
const REMEMBER_SEC = 5 * 60;
/** 图片回答完之前一直占内存，所有回答加起来不超过这么大 */
const TOTAL_BYTES = 8 * 1024 * 1024;
const MEMORY_WAIT_MS = 20_000;

type ImageData = Record<string, unknown>;

let used = 0;
const waiting: (() => void)[] = [];

const hasRoom = () => used + MAX_BYTES <= TOTAL_BYTES;

function free(bytes: number): void {
  used -= bytes;
  while (waiting.length > 0 && hasRoom()) {
    used += MAX_BYTES;
    waiting.shift()!();
  }
}

/** 先按最大的占用，排队等到有空位；等太久返回 false，按看不到图片回答 */
async function takeMemory(waitMs: number): Promise<boolean> {
  if (waiting.length === 0 && hasRoom()) {
    used += MAX_BYTES;
    return true;
  }
  if (waitMs <= 0) return false;
  return new Promise((resolve) => {
    const take = () => {
      clearTimeout(timer);
      resolve(true);
    };
    const timer = setTimeout(() => {
      waiting.splice(waiting.indexOf(take), 1);
      resolve(false);
    }, waitMs);
    waiting.push(take);
  });
}

/** 只看文件内容，平台给的类型不一定对。几家模型都支持这四种 */
function imageType(bytes: Buffer): LlmImage['mediaType'] | null {
  if (bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return 'image/jpeg';
  if (bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (bytes.toString('latin1', 0, 4) === 'GIF8') return 'image/gif';
  if (bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}

/** 超时就不等了，不管 openImage 里面用了什么时限 */
function within<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    work.then(resolve, reject);
    if (signal.aborted) return reject(signal.reason);
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  });
}

async function download(bot: Bot, data: ImageData, maxBytes: number, signal: AbortSignal): Promise<LlmImage> {
  let response = await within(bot.openImage(data, signal), signal);
  if (!response) {
    const url = String(data.url ?? '');
    if (!url) throw new Error('没有图片地址');
    // QQ 频道的附件地址不带协议
    response = await safeFetch(/^https?:\/\//i.test(url) ? url : `https://${url}`, { signal });
  }
  if (!response.ok || Number(response.headers.get('content-length') ?? 0) > maxBytes) {
    await response.body?.cancel();
    throw new Error(response.ok ? '图片太大' : `HTTP ${response.status}`);
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of (response.body ?? []) as unknown as AsyncIterable<Uint8Array>) {
    size += chunk.byteLength;
    if (size > maxBytes) throw new Error('图片太大');
    chunks.push(chunk);
  }
  const bytes = Buffer.concat(chunks);
  const mediaType = imageType(bytes);
  if (!mediaType) throw new Error('不支持的图片格式');
  return { mediaType, data: bytes.toString('base64') };
}

function imagesIn(event: BotEvent): ImageData[] {
  if (event.type !== 'message') return [];
  return (event as MessageEvent).content.filter((seg) => seg.type === 'image').map((seg) => seg.data);
}

function rememberKey(event: BotEvent): string | null {
  const peer = resolveChatMemoryPeer(event);
  // 群里前面的图多半是别人发的，不拿来回答
  return peer?.peerType === 'contact' ? `chat:images:${peer.botId}:${peer.peerId}` : null;
}

/** 同一张图可能记下两次，如重试或几条流程都用到 */
const sameImage = (a: ImageData) => (b: ImageData) => (a.file ?? a.url) === (b.file ?? b.url);

/** 几张图同时到时，一张一张记，免得互相覆盖 */
const PREVIOUS_WAIT_MS = 3_000;
const remembering = new Map<string, Promise<void>>();

/** 记下私聊里刚发来的图片（只记在哪里取），接着问的那句话要用 */
export async function rememberImages(event: BotEvent): Promise<void> {
  const images = imagesIn(event);
  const key = rememberKey(event);
  if (images.length === 0 || !key) return;
  const previous = remembering.get(key);
  // 前一张卡住时不一直等
  const ready = previous && Promise.race([previous, new Promise<void>((resolve) => setTimeout(resolve, PREVIOUS_WAIT_MS))]);
  const work = (ready ?? Promise.resolve()).then(async () => {
    const before = (await getKvRedis().get<ImageData[]>(key)) ?? [];
    const others = before.filter((image) => !images.some(sameImage(image)));
    await getKvRedis().set(key, [...others, ...images].slice(-MAX_IMAGES), { ex: REMEMBER_SEC });
  }).catch((e) => console.warn('[Chat] remember images failed', e));
  remembering.set(key, work);
  await work;
  if (remembering.get(key) === work) remembering.delete(key);
}

export interface AnswerImages {
  /** 按发来的先后排 */
  images: LlmImage[];
  /** 其中有几张是前面的消息里发的，排在最前面 */
  earlier: number;
  /** 有没取到的 */
  missed: boolean;
  /** 回答完要调用，让出内存 */
  release: () => void;
}

/** 取这次回答要看的图片。取不到的跳过，不影响回答 */
export async function loadImages(bot: Bot, event: BotEvent): Promise<AnswerImages> {
  const own = imagesIn(event);
  const key = rememberKey(event);
  const remembered = (key && (await getKvRedis().get<ImageData[]>(key).catch(() => null))) || [];
  const before = remembered.filter((image) => !own.some(sameImage(image)));
  const wanted = [...before.map((data) => ({ data, own: false })), ...own.map((data) => ({ data, own: true }))];
  const none = { images: [], earlier: 0, missed: wanted.length > 0, release: () => undefined };
  if (wanted.length === 0) return none;

  const passive = wechatMpPassiveReplyStorage.getStore()?.open;
  if (!(await takeMemory(passive ? 0 : MEMORY_WAIT_MS))) return none;
  const signal = AbortSignal.timeout(passive ? PASSIVE_TIMEOUT_MS : TIMEOUT_MS);
  const loaded: { image: LlmImage; own: boolean }[] = [];
  // 没取到前面消息里的图不要紧，除非这条消息没有图，问的就是前面的
  let missed = own.length > MAX_IMAGES;
  let left = MAX_BYTES;
  // 先取最新的，放不下时舍弃前面的
  for (const item of wanted.slice(-MAX_IMAGES).reverse()) {
    try {
      const image = await download(bot, item.data, left, signal);
      left -= Buffer.byteLength(image.data, 'base64');
      loaded.unshift({ image, own: item.own });
    } catch (e) {
      if (item.own || own.length === 0) missed = true;
      console.warn('[Chat] load image failed', e instanceof Error ? e.message : e);
    }
  }
  // 这次发来的一张都没取到时，前面的也不给，免得模型把旧图当成新图来答
  if (own.length > 0 && !loaded.some((l) => l.own)) {
    free(MAX_BYTES);
    return none;
  }
  // 按实际大小占用
  free(left);
  let held = MAX_BYTES - left;
  return {
    images: loaded.map((l) => l.image),
    earlier: loaded.filter((l) => !l.own).length,
    missed,
    release: () => {
      free(held);
      held = 0;
    },
  };
}
