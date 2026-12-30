/**
 * 向 OneAd、OneTrack 发送一次的结果。sent 已处理；retry 过会儿再发；
 * wait 对方还没准备好，一直等，不算次数；attention 要管理员处理
 */
export interface ReportResult {
  state: 'sent' | 'retry' | 'wait' | 'attention';
  result: string;
}

export const shouldRetry = (status: number) => status === 408 || status === 429 || status >= 500;
