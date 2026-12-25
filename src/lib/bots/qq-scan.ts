import { randomUUID } from 'node:crypto';
import { startQrConnect, type QrConnectCredentials } from '@tencent-connect/qqbot-connector';
import qrcode from 'qrcode-generator';
import { canHoldSockets } from './qq-socket';

/**
 * 用手机 QQ 扫码拿到机器人的 AppID 和 AppSecret，用的是 QQ 官方给第三方平台的 SDK。
 * https://bot.qq.com/wiki/agent-qqbot/
 * 等待扫码的过程只留在这个进程的内存里，所以和长连接一样要一直运行的服务器。
 */

export const canScanQQ = canHoldSockets;

const LIFE_MS = 10 * 60_000;
/** 页面关掉以后不再等 */
const UNWATCHED_MS = 30_000;
const MAX_SCANS = 200;

type Scan = { userId: string; url: string; credentials: QrConnectCredentials | null; failed: boolean; watchedAt: number; end: () => void };
const scans = ((globalThis as { __qqScans?: Map<string, Scan> }).__qqScans ??= new Map<string, Scan>());

/** 每人同时只有一个；太多人在扫时返回 null */
export function startQQScan(userId: string): string | null {
  for (const scan of [...scans.values()]) if (scan.userId === userId) scan.end();
  if (scans.size >= MAX_SCANS) return null;
  const id = randomUUID();
  const startedAt = Date.now();
  const scan: Scan = { userId, url: '', credentials: null, failed: false, watchedAt: startedAt, end: () => {} };
  const stop = startQrConnect(
    {
      onQrDisplayed: (url) => (scan.url = url),
      onSuccess: ([credentials]) => (credentials?.appId && credentials.appSecret ? (scan.credentials = credentials) : (scan.failed = true)),
      onFailure: () => (scan.failed = true),
    },
    { displayQrCodeToConsole: false },
  );
  const timer = setInterval(() => {
    if (Date.now() - startedAt > LIFE_MS || Date.now() - scan.watchedAt > UNWATCHED_MS) scan.end();
  }, 5_000);
  timer.unref?.();
  scan.end = () => {
    clearInterval(timer);
    scans.delete(id);
    stop();
  };
  scans.set(id, scan);
  return id;
}

function toImage(url: string): string {
  const code = qrcode(0, 'M');
  code.addData(url);
  code.make();
  return `data:image/svg+xml;base64,${Buffer.from(code.createSvgTag({ cellSize: 4, margin: 8, scalable: true })).toString('base64')}`;
}

export type ScanState = { state: 'waiting'; url: string; image: string } | { state: 'starting' } | { state: 'over' };

/** 扫好以后凭据只能取一次，取走就结束 */
export function checkQQScan(id: string, userId: string): ScanState | { state: 'scanned'; credentials: QrConnectCredentials } {
  const scan = scans.get(id);
  if (!scan || scan.userId !== userId) return { state: 'over' };
  scan.watchedAt = Date.now();
  if (scan.credentials || scan.failed) scan.end();
  if (scan.credentials) return { state: 'scanned', credentials: scan.credentials };
  if (scan.failed) return { state: 'over' };
  return scan.url ? { state: 'waiting', url: scan.url, image: toImage(scan.url) } : { state: 'starting' };
}
