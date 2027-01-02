import { createDecipheriv, randomBytes, randomUUID } from 'node:crypto';

/**
 * 微信官方的 iLink 接口：让个人微信里的 ClawBot 和外面的程序说话。
 * https://github.com/Tencent/openclaw-weixin/blob/main/docs/protocol_zh_CN.md
 */

const HOME = 'https://ilinkai.weixin.qq.com';
const CDN = 'https://novac2c.cdn.weixin.qq.com/c2c';
/** 前三段必须是官方插件的版本，太新的那边不认，自己的写在后面 */
const VERSION = '3.0.1';
const CHANNEL_VERSION = `${VERSION}/serverless-bot-1.0.0`;
const AGENT = 'ServerlessBot/1.0';
const TIMEOUT_MS = 15_000;
const MAX_IMAGE = 8 * 1024 * 1024;

/** 登录失效，要重新扫码 */
const LOGIN_LOST = -14;
/** 他 24 小时没说话，或者这一轮能发的条数用完了 */
const WINDOW_CLOSED = -2;

export type Credentials = { token: string; baseUrl: string };
type Media = { encrypt_query_param?: string; aes_key?: string; full_url?: string };
export type ClawItem = {
  type?: number;
  text_item?: { text?: string };
  image_item?: { aeskey?: string; media?: Media };
  voice_item?: { text?: string };
  file_item?: { file_name?: string };
  ref_msg?: { title?: string; message_item?: ClawItem };
};
export type ClawMessage = { message_id?: string | number; from_user_id?: string; create_time_ms?: number; message_type?: number; context_token?: string; item_list?: ClawItem[] };
type Answer = { ret?: number; errcode?: number; errmsg?: string };

export class LoginLost extends Error {
  constructor() {
    super('微信登录失效，要重新扫码 (login expired)');
  }
}

/** 地址是那边给的，只连腾讯自己的 */
export function tencentUrl(url: string): string | null {
  try {
    const { protocol, hostname, port, username, password, origin } = new URL(url);
    return protocol === 'https:' && !port && !username && !password && hostname.endsWith('.qq.com') ? origin : null;
  } catch {
    return null;
  }
}

/** 编号比 JS 的安全整数大，先变成文字再解析 */
const parse = <T>(text: string): T => JSON.parse(text.replace(/("(?:message_id|msg_id|svr_id)"\s*:\s*)(\d+)/g, '$1"$2"')) as T;

const appHeaders = () => {
  const [major, minor, patch] = VERSION.split('.').map(Number);
  return { 'iLink-App-Id': 'bot', 'iLink-App-ClientVersion': String((major << 16) | (minor << 8) | patch) };
};

async function call<T>(url: string, init: RequestInit, timeoutMs: number, signal?: AbortSignal): Promise<T> {
  const timeout = AbortSignal.timeout(timeoutMs);
  const res = await fetch(url, { ...init, redirect: 'error', signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
  const text = await res.text();
  if (!res.ok) throw new Error(`微信接口出错：HTTP ${res.status} ${text.slice(0, 100)}`);
  return parse<T>(text);
}

function post<T>(baseUrl: string, path: string, body: object, { token, timeoutMs = TIMEOUT_MS, signal }: { token?: string; timeoutMs?: number; signal?: AbortSignal }): Promise<T> {
  const origin = tencentUrl(baseUrl);
  if (!origin) throw new Error('微信给的地址不对');
  return call<T>(
    `${origin}/ilink/bot/${path}`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        AuthorizationType: 'ilink_bot_token',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        'X-WECHAT-UIN': Buffer.from(String(randomBytes(4).readUInt32BE())).toString('base64'),
        ...appHeaders(),
      },
      body: JSON.stringify(token ? { ...body, base_info: { channel_version: CHANNEL_VERSION, bot_agent: AGENT } } : body),
    },
    timeoutMs,
    signal,
  );
}

// ==================== 扫码 ====================

export async function getQrCode(): Promise<{ qrcode: string; url: string }> {
  const { qrcode, qrcode_img_content: url } = await post<{ qrcode?: string; qrcode_img_content?: string }>(HOME, 'get_bot_qrcode?bot_type=3', { local_token_list: [] }, {});
  if (!qrcode || !url) throw new Error('微信没有给出二维码');
  return { qrcode, url };
}

export type QrStatus = { status: string; bot_token?: string; ilink_bot_id?: string; baseurl?: string; ilink_user_id?: string; redirect_host?: string };
/** 没有变化时那边会拖着不回，最多约 35 秒 */
export const getQrStatus = (qrcode: string, { host, code, signal }: { host?: string; code?: string; signal: AbortSignal }): Promise<QrStatus> =>
  call<QrStatus>(`${host ?? HOME}/ilink/bot/get_qrcode_status?${new URLSearchParams({ qrcode, ...(code ? { verify_code: code } : {}) })}`, { headers: appHeaders() }, 40_000, signal);

// ==================== 收发 ====================

const check = ({ ret, errcode, errmsg }: Answer) => {
  if (ret === LOGIN_LOST || errcode === LOGIN_LOST) throw new LoginLost();
  if (ret === WINDOW_CLOSED) throw new Error('微信不让发了：他 24 小时没说话，或这一轮的条数用完了 (chat window closed)');
  if (ret || errcode) throw new Error(`微信接口返回 ${ret || errcode} ${errmsg ?? ''}`.trim());
};

export type Updates = Answer & { msgs?: ClawMessage[]; get_updates_buf?: string; longpolling_timeout_ms?: number };
/** 等新消息。没有消息时那边会拖着不回 */
export async function getUpdates({ token, baseUrl }: Credentials, cursor: string, waitMs: number, signal: AbortSignal): Promise<Updates> {
  const updates = await post<Updates>(baseUrl, 'getupdates', { get_updates_buf: cursor }, { token, timeoutMs: waitMs + 10_000, signal });
  check(updates);
  return updates;
}

/** 返回那边给的编号。说成功了却没给编号的，手机上多半看不到，不能当成发出去了 */
export async function sendText({ token, baseUrl }: Credentials, to: string, contextToken: string, text: string): Promise<string> {
  const msg = { from_user_id: '', to_user_id: to, client_id: randomUUID(), message_type: 2, message_state: 2, context_token: contextToken, item_list: [{ type: 1, text_item: { text } }] };
  const sent = await post<Answer & { message_id?: string }>(baseUrl, 'sendmessage', { msg }, { token });
  check(sent);
  if (!sent.message_id) throw new Error('微信说发了，但没给编号，不一定送到 (no message id)');
  return sent.message_id;
}

export async function typingTicket({ token, baseUrl }: Credentials, to: string, contextToken: string): Promise<string | null> {
  const { ret, typing_ticket: ticket } = await post<Answer & { typing_ticket?: string }>(baseUrl, 'getconfig', { ilink_user_id: to, context_token: contextToken }, { token });
  return ret ? null : ticket || null;
}

export const sendTyping = ({ token, baseUrl }: Credentials, to: string, ticket: string, on: boolean): Promise<unknown> =>
  post(baseUrl, 'sendtyping', { ilink_user_id: to, typing_ticket: ticket, status: on ? 1 : 2 }, { token });

export const notify = ({ token, baseUrl }: Credentials, what: 'start' | 'stop'): Promise<unknown> => post(baseUrl, `msg/notify${what}`, {}, { token, timeoutMs: 5_000 });

// ==================== 图片 ====================

/** 存在消息里的取图办法 */
export type ImageRef = { query?: string; link?: string; key?: string };

export function imageRef({ aeskey, media }: NonNullable<ClawItem['image_item']>): ImageRef | null {
  if (!media?.full_url && !media?.encrypt_query_param) return null;
  return { query: media.encrypt_query_param, link: media.full_url, key: aeskey || (media.aes_key ? Buffer.from(media.aes_key, 'base64').toString('latin1') : undefined) };
}

/** 密钥有两种写法：16 个字节，或 32 位十六进制 */
function keyBytes(key: string): Buffer {
  const bytes = /^[0-9a-f]{32}$/i.test(key) ? Buffer.from(key, 'hex') : Buffer.from(key, 'latin1');
  if (bytes.length !== 16) throw new Error('图片的密钥不对');
  return bytes;
}

export async function openClawImage({ query, link, key }: ImageRef, signal: AbortSignal): Promise<Buffer> {
  const url = link && tencentUrl(link) ? link : query ? `${CDN}/download?encrypted_query_param=${encodeURIComponent(query)}` : null;
  if (!url) throw new Error('没有图片地址');
  const res = await fetch(url, { redirect: 'error', signal });
  if (!res.ok || !res.body) throw new Error(`微信图片 HTTP ${res.status}`);
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
    size += chunk.length;
    if (size > MAX_IMAGE) throw new Error('图片太大');
    chunks.push(chunk);
  }
  const data = Buffer.concat(chunks);
  if (!key) return data;
  const decipher = createDecipheriv('aes-128-ecb', keyBytes(key), null);
  return Buffer.concat([decipher.update(data), decipher.final()]);
}
