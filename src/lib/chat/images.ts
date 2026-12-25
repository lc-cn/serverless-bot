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
/** 图片回答完之前一直占内存，同时处理的不能太多 */
const MAX_ANSWERS = 4;
const SLOT_WAIT_MS = 20_000;

type ImageData = Record<string, unknown>;

let answering = 0;
const waiting: (() => void)[] = [];

/** 排队等一个位置；等太久返回 null，按看不到图片回答 */
async function takeSlot(): Promise<(() => void) | null> {
  if (answering < MAX_ANSWERS) answering++;
  else {
    const got = await new Promise<boolean>((resolve) => {
      const take = () => {
        clearTimeout(timer);
        resolve(true);
      };
      const timer = setTimeout(() => {
        waiting.splice(waiting.indexOf(take), 1);
        resolve(false);
      }, SLOT_WAIT_MS);
      waiting.push(take);
    });
    if (!got) return null;
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    // 位置直接交给下一个，人数不变
    const next = waiting.shift();
    if (next) next();
    else answering--;
  };
}

/** 只看文件内容，平台给的类型不一定对。几家模型都支持这四种 */
function imageType(bytes: Buffer): LlmImage['mediaType'] | null {
  if (bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return 'image/jpeg';
  if (bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (bytes.toString('latin1', 0, 4) === 'GIF8') return 'image/gif';
  if (bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}

async function download(bot: Bot, data: ImageData, maxBytes: number): Promise<LlmImage> {
  const signal = AbortSignal.timeout(wechatMpPassiveReplyStorage.getStore()?.open ? PASSIVE_TIMEOUT_MS : TIMEOUT_MS);
  let response = await bot.openImage(data, signal);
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

/** 记下私聊里刚发来的图片（只记在哪里取），接着问的那句话要用 */
export async function rememberImages(event: BotEvent): Promise<void> {
  const images = imagesIn(event);
  const key = rememberKey(event);
  if (images.length === 0 || !key) return;
  try {
    const before = (await getKvRedis().get<ImageData[]>(key)) ?? [];
    await getKvRedis().set(key, [...before, ...images].slice(-MAX_IMAGES), { ex: REMEMBER_SEC });
  } catch (e) {
    console.warn('[Chat] remember images failed', e);
  }
}

export interface AnswerImages {
  images: LlmImage[];
  /** 这条消息或前面刚发的图片，有没取到的 */
  missed: boolean;
  /** 回答完要调用，让出位置 */
  release: () => void;
}

/** 取这次回答要看的图片。取不到的跳过，不影响回答 */
export async function loadImages(bot: Bot, event: BotEvent): Promise<AnswerImages> {
  const none = { images: [], missed: false, release: () => undefined };
  let wanted = imagesIn(event);
  const key = rememberKey(event);
  if (key) {
    // 几张图常常分成几条发，记下的已经包括这一条里的
    const remembered = await getKvRedis().get<ImageData[]>(key).catch(() => null);
    if (remembered?.length) wanted = remembered;
  }
  if (wanted.length === 0) return none;
  const release = await takeSlot();
  if (!release) return { ...none, missed: true };
  const images: LlmImage[] = [];
  let missed = wanted.length > MAX_IMAGES;
  let left = MAX_BYTES;
  for (const data of wanted.slice(-MAX_IMAGES)) {
    try {
      const image = await download(bot, data, left);
      left -= Buffer.byteLength(image.data, 'base64');
      images.push(image);
    } catch (e) {
      missed = true;
      console.warn('[Chat] load image failed', e instanceof Error ? e.message : e);
    }
  }
  if (images.length === 0) release();
  return { images, missed, release };
}
