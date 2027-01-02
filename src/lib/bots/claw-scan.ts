import { randomUUID } from 'node:crypto';
import { getQrCode, getQrStatus, tencentUrl, type QrStatus } from '@/adapters/wechat-claw/ilink';
import { errorForLog } from '@/lib/shared/log-privacy';
import { qrImage } from '@/lib/shared/qr-image';
import { hasAnyPermission } from '@/lib/persistence/data';
import { canHoldSockets } from './gateway-socket';

/**
 * 用微信扫码，把自己微信里的 ClawBot 接过来。等扫码的过程留在这个进程的内存里。
 * 试用期只给管理员接自己的微信：给别人接要先由运营的人实名扫码，还没有做。
 */

export const canScanClaw = (user: { permissions?: string[] }): boolean => canHoldSockets() && hasAnyPermission(user.permissions ?? [], ['bots:manage', 'adapters:manage']);

const LIFE_MS = 8 * 60_000;
const MAX_CODES = 3;
const MAX_SCANS = 20;
const AGAIN_MS = 1_000;

/** 存进机器人里的 */
export type ClawLogin = { botToken: string; baseUrl: string; botId: string; userId: string };
type Scan = {
  userId: string;
  url: string;
  /** 扫过了，等他在手机上点确认 */
  seen: boolean;
  /** 手机上显示了一个数字，要在网页上填。wrong 是上次填的不对 */
  pin: 'ask' | 'wrong' | null;
  code: string;
  login: ClawLogin | null;
  taken: boolean;
  botId: string;
  failed: 'failed' | 'bound' | 'pinBlocked' | null;
  left: AbortController;
};
const scans = ((globalThis as { __clawScans?: Map<string, Scan> }).__clawScans ??= new Map<string, Scan>());

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms).unref?.());

export function startClawScan(userId: string): string | null {
  for (const [id, scan] of scans) if (scan.userId === userId) end(id);
  if (scans.size >= MAX_SCANS) return null;
  const id = randomUUID();
  const scan: Scan = { userId, url: '', seen: false, pin: null, code: '', login: null, taken: false, botId: '', failed: null, left: new AbortController() };
  scans.set(id, scan);
  setTimeout(() => end(id), LIFE_MS).unref?.();
  watch(scan).catch((e) => {
    console.warn('[WechatClaw] scan failed', errorForLog(e));
    scan.failed ??= 'failed';
  });
  return id;
}

function end(id: string): void {
  scans.get(id)?.left.abort();
  scans.delete(id);
}

async function watch(scan: Scan): Promise<void> {
  const { signal } = scan.left;
  for (let codes = 0; codes < MAX_CODES; codes++) {
    const { qrcode, url } = await getQrCode();
    Object.assign(scan, { url, seen: false, pin: null, code: '' });
    let host: string | undefined;
    for (let fresh = true; fresh && !signal.aborted; await pause(AGAIN_MS)) {
      // 等他填数字
      if (scan.pin && !scan.code) continue;
      const { code } = scan;
      // 没问到就当成没变化，接着问
      const now: QrStatus = await getQrStatus(qrcode, { host, code: code || undefined, signal }).catch(() => ({ status: 'wait' }));
      if (now.status.includes('need_verifycode')) Object.assign(scan, { pin: code ? 'wrong' : 'ask', code: '' });
      else if (now.status === 'scaned') Object.assign(scan, { seen: true, pin: null, code: '' });
      else if (now.status === 'scaned_but_redirect') host = (now.redirect_host && tencentUrl(`https://${now.redirect_host}`)) || host;
      else if (now.status === 'expired') fresh = false;
      else if (now.status === 'verify_code_blocked') return void (scan.failed = 'pinBlocked');
      else if (now.status === 'binded_redirect') return void (scan.failed = 'bound');
      else if (now.status === 'confirmed') {
        const { bot_token: botToken, ilink_bot_id: botId, ilink_user_id: userId, baseurl } = now;
        const baseUrl = tencentUrl(baseurl || 'https://ilinkai.weixin.qq.com');
        if (!botToken || !botId || !userId || !baseUrl) throw new Error('微信没有给全登录信息');
        scan.login = { botToken, baseUrl, botId, userId };
        return;
      }
    }
    if (signal.aborted) return;
  }
  scan.failed = 'failed';
}

export type ClawScanState =
  | { state: 'starting' | 'over' | 'failed' | 'bound' | 'pinBlocked' }
  | { state: 'waiting'; image: string; seen: boolean; pin: Scan['pin'] }
  | { state: 'done'; botId: string };

/** 接好以后记下是哪个机器人，那次请求没等到结果的回来再问；没接好就结束 */
export function finishClawScan(id: string, botId: string | null): void {
  const scan = scans.get(id);
  if (scan && botId) scan.botId = botId;
  else end(id);
}

/** 扫好以后登录信息只能取一次 */
export function checkClawScan(id: string, userId: string, code?: string): ClawScanState | { state: 'scanned'; login: ClawLogin } {
  const scan = scans.get(id);
  if (!scan || scan.userId !== userId) return { state: 'over' };
  if (scan.botId) return { state: 'done', botId: scan.botId };
  if (scan.login) {
    if (scan.taken) return { state: 'starting' };
    scan.taken = true;
    return { state: 'scanned', login: scan.login };
  }
  if (scan.failed) {
    end(id);
    return { state: scan.failed };
  }
  if (code && scan.pin) scan.code = code;
  return scan.url ? { state: 'waiting', image: qrImage(scan.url), seen: scan.seen, pin: scan.code ? null : scan.pin } : { state: 'starting' };
}
