export type ModelErrorKind = 'key' | 'quota' | 'model' | 'busy';

/** 从模型服务返回的状态码看出该怎么处理；看不出时返回 null，界面只显示原文 */
export function modelErrorKind(error: string): ModelErrorKind | null {
  const status = Number(/LLM HTTP (\d{3})/.exec(error)?.[1]);
  if (status === 401 || status === 403) return 'key';
  if (status === 402 || status === 429) return 'quota';
  if (status === 404) return 'model';
  if (status >= 500) return 'busy';
  return null;
}
