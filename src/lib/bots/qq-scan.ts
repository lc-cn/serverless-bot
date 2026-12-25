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
const MAX_SCANS = 200;

type Scan = { userId: string; url: string; credentials: QrConnectCredentials | null; taken: boolean; botId: string; failed: boolean; end: () => void };
const scans = ((globalThis as { __qqScans?: Map<string, Scan> }).__qqScans ??= new Map<string, Scan>());

/** 每人同时只有一个；太多人在扫时返回 null */
export function startQQScan(userId: string): string | null {
  for (const scan of [...scans.values()]) if (scan.userId === userId) scan.end();
  if (scans.size >= MAX_SCANS) return null;
  const id = randomUUID();
  const scan: Scan = { userId, url: '', credentials: null, taken: false, botId: '', failed: false, end: () => {} };
  const stop = startQrConnect(
    {
      onQrDisplayed: (url) => (scan.url = url),
      onSuccess: ([credentials]) => (credentials?.appId && credentials.appSecret ? (scan.credentials = credentials) : (scan.failed = true)),
      onFailure: () => (scan.failed = true),
    },
    { displayQrCodeToConsole: false },
  );
  // 在同一台手机上打开 QQ 时，浏览器会停在后台不来问，所以不能因为没人问就提前结束
  const timer = setTimeout(() => scan.end(), LIFE_MS);
  timer.unref?.();
  scan.end = () => {
    clearTimeout(timer);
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

export type ScanState = { state: 'waiting'; url: string; image: string } | { state: 'starting' } | { state: 'over' } | { state: 'failed' } | { state: 'done'; botId: string };

/** 接好以后记下是哪个机器人：手机切到后台时，那次请求可能没有等到结果，回来会再问。没接好就结束 */
export function finishQQScan(id: string, botId: string | null): void {
  const scan = scans.get(id);
  if (scan && botId) scan.botId = botId;
  else scan?.end();
}

/** 扫好以后凭据只能取一次 */
export function checkQQScan(id: string, userId: string): ScanState | { state: 'scanned'; credentials: QrConnectCredentials } {
  const scan = scans.get(id);
  if (!scan || scan.userId !== userId) return { state: 'over' };
  if (scan.botId) return { state: 'done', botId: scan.botId };
  if (scan.taken) return { state: 'starting' };
  if (scan.credentials) {
    const { credentials } = scan;
    scan.credentials = null;
    scan.taken = true;
    return { state: 'scanned', credentials };
  }
  if (scan.failed) {
    scan.end();
    return { state: 'failed' };
  }
  return scan.url ? { state: 'waiting', url: scan.url, image: toImage(scan.url) } : { state: 'starting' };
}
