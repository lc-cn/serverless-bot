import { after } from 'next/server';

/** 不等它做完就继续。work 要自己处理错误；在按请求运行的平台上，响应以后也会等它做完 */
export function inBackground(work: Promise<unknown>): void {
  try {
    after(() => work);
  } catch {
    // 不在请求里（例如平台的长连接收到的消息），进程一直在，不用另外等
  }
}
