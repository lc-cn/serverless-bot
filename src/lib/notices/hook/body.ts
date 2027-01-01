/** 读外面发来的内容：边读边数，超过上限就停 */

export const MAX_BODY = 256 * 1024;

export async function readBody(request: Request, max = MAX_BODY): Promise<Buffer | null> {
  if (Number(request.headers.get('content-length')) > max) return null;
  const reader = request.body?.getReader();
  if (!reader) return Buffer.alloc(0);
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return Buffer.concat(parts);
    if ((size += value.length) > max) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    parts.push(value);
  }
}

/** 有的软件把内容直接拼进 JSON，换行没有写成 \n。引号没写对的救不回来 */
function escapeBreaks(text: string): string {
  let out = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted && c === '\\') {
      out += c + (text[++i] ?? '');
      continue;
    }
    if (c === '"') quoted = !quoted;
    out += quoted && c < ' ' ? JSON.stringify(c).slice(1, -1) : c;
  }
  return out;
}

function json(text: string): unknown {
  for (const tried of [text, escapeBreaks(text)]) {
    try {
      return JSON.parse(tried) as unknown;
    } catch {
      // 换一种再试
    }
  }
  return undefined;
}

/** GitHub、Slack 用 payload，Uptime Kuma 用 data，里面是一整份 JSON */
function unwrap(form: Record<string, string>): unknown {
  for (const key of ['payload', 'data']) {
    const inner = form[key] && Object.keys(form).length === 1 ? json(form[key]) : undefined;
    if (inner && typeof inner === 'object') return inner;
  }
  return form;
}

/** 收 JSON、表单编码和纯文字。读不懂的返回 undefined */
export async function parseBody(bytes: Buffer, contentType: string): Promise<unknown> {
  const text = bytes.toString('utf8').replace(/^\uFEFF/, '').trim();
  if (!text) return undefined;
  const type = contentType.toLowerCase();
  if (type.startsWith('multipart/form-data')) {
    const form = await new Response(new Uint8Array(bytes), { headers: { 'Content-Type': contentType } }).formData().catch(() => null);
    return form ? unwrap(Object.fromEntries([...form].filter((x): x is [string, string] => typeof x[1] === 'string'))) : undefined;
  }
  // 有的软件不写类型，或者写错
  if (/^[[{"]/.test(text)) {
    const parsed = json(text);
    if (parsed !== undefined) return parsed;
  }
  if (type.startsWith('application/x-www-form-urlencoded')) {
    const params = new URLSearchParams(text);
    // curl -d "备份好了" 也会写成这个类型
    if (params.size === 1 && !text.includes('=')) return [...params.keys()][0];
    return unwrap(Object.fromEntries(params));
  }
  return type.startsWith('text/') ? text : undefined;
}
