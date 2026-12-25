import { randomBytes } from 'node:crypto';
import { wechatMpErrorText } from '@/lib/bots/wechat-mp-error';
import { outboundFetch } from '@/lib/http/outbound-fetch';
import { platformFetch } from '@/lib/http/platform-fetch';

const BASE = 'https://api.weixin.qq.com/cgi-bin';

/** 凭证失效：重置过 AppSecret，或被别处强制刷新，旧的就不能用了 */
const STALE_TOKEN = [40001, 40014, 42001];

const tokenCache = new Map<string, { token: string; expiresAt: number }>();

/** 微信返回的错误，文字里有错误码和原因 */
export class WechatMpError extends Error {
  constructor(
    readonly code: number | undefined,
    message: string | undefined,
  ) {
    super(wechatMpErrorText(code, message));
  }
}

type Reply = { errcode?: number; errmsg?: string };

/** 调用公众号的接口：管理凭证，失效时重新获取再试一次，出错时抛出 WechatMpError */
export class WechatMpApi {
  constructor(
    readonly appId: string,
    private readonly appSecret: string,
  ) {}

  /** 密钥也要算进去，否则填错密钥的机器人会用上别人的凭证 */
  private get cacheKey(): string {
    return `${this.appId}:${this.appSecret}`;
  }

  /** 用稳定版接口：普通的那个每取一次，同一个公众号的其他系统手里的凭证就失效 */
  private async getToken(): Promise<string> {
    if (!this.appId || !this.appSecret) throw new Error('appId / appSecret missing');
    const now = Date.now();
    const hit = tokenCache.get(this.cacheKey);
    if (hit && hit.expiresAt > now + 60_000) return hit.token;
    const res = await platformFetch(
      `${BASE}/stable_token`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
        body: JSON.stringify({ grant_type: 'client_credential', appid: this.appId, secret: this.appSecret }),
      },
      outboundFetch,
    );
    const j = (await res.json()) as Reply & { access_token?: string; expires_in?: number };
    if (!j.access_token) throw new WechatMpError(j.errcode, j.errmsg);
    tokenCache.set(this.cacheKey, { token: j.access_token, expiresAt: now + (Number(j.expires_in) || 7200) * 1000 });
    return j.access_token;
  }

  private async request<T>(path: string, init: RequestInit): Promise<T> {
    for (let retried = false; ; retried = true) {
      const token = await this.getToken();
      const res = await platformFetch(
        `${BASE}/${path}${path.includes('?') ? '&' : '?'}access_token=${encodeURIComponent(token)}`,
        init,
        outboundFetch,
      );
      const result = (await res.json()) as T & Reply;
      if (!result.errcode) return result;
      if (retried || !STALE_TOKEN.includes(result.errcode)) throw new WechatMpError(result.errcode, result.errmsg);
      // 同时发的另一条可能已经换过新的
      if (tokenCache.get(this.cacheKey)?.token === token) tokenCache.delete(this.cacheKey);
    }
  }

  get<T>(path: string): Promise<T> {
    return this.request<T>(path, {});
  }

  post<T>(path: string, body: unknown): Promise<T> {
    return this.request<T>(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify(body),
    });
  }

  /** 上传图片，换成 3 天内能用的编号。没有认证的公众号也能用 */
  async uploadImage(jpeg: Uint8Array): Promise<string> {
    const boundary = `----bot${randomBytes(12).toString('hex')}`;
    const body = Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="media"; filename="image.jpg"\r\nContent-Type: image/jpeg\r\n\r\n`),
      jpeg,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]);
    const { media_id } = await this.request<{ media_id?: string }>('media/upload?type=image', {
      method: 'POST',
      headers: { 'Content-Type': `multipart/form-data; boundary=${boundary}` },
      body,
    });
    if (!media_id) throw new Error('no media_id');
    return media_id;
  }
}
