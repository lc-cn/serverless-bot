import { createHash } from 'node:crypto';
import { z } from 'zod';
import { db } from '@/lib/data-layer';
import { getSqlDialect } from '@/lib/database/sql-dialect';
import { appendToDocument, KNOWLEDGE_LIMITS, listDocuments, saveDocument, tokenize } from './knowledge';

/** 每个机器人最多留这么多条，超过时去掉最久没人问的 */
const KEEP = 100;
const QUESTION_CHARS = 300;

export type UnansweredQuestion = { id: string; question: string; times: number; lastAt: number };

export const AnswerSchema = z.object({
  question: z.string().trim().min(1).max(500),
  answer: z.string().trim().min(1).max(5_000),
});

/** 加在要求和资料后面，让模型说明没有答案，或者对方要找真人。标记由 takeUnansweredMark 去掉，不会发给对方 */
export const UNANSWERED_PROMPT =
  '如果对方在问和你的职责有关的事，而上面的内容和工具里都没有答案，就说明不确定、不要编造，并在回答的最后另起一行写 [[NO_ANSWER: 对方的问题]]。问题要写完整，单独看也能懂，不要写姓名、电话等个人信息。这一行只给机器人主人看。打招呼、闲聊和已经有答案时不要写。如果对方明确要找真人，就写 [[NO_ANSWER: HUMAN]]。';

const MARK = /[[【]\\?[[【]\s{0,3}[*`]{0,2}NO\\?[_ ]ANSWER[*`]{0,2}/i;
const MARK_END = /\\?[\]】]\\?[\]】](?![\]】])/;
/** 问题写成了几行 */
const MULTILINE_MARK = /[[【]\\?[[【]\s{0,3}[*`]{0,2}NO\\?[_ ]ANSWER[^\n\]】]{0,500}(?:\n[^\n\]】]{0,300}){1,4}[\]】]\\?[\]】]/gi;
/** 一行里最多处理这么多个标记，后面的整段去掉 */
const MARKS_PER_LINE = 10;

/** 去掉末尾包着标记的空白和 Markdown 符号；逐字检查，很长的空白也不会变慢 */
function trimDecoration(text: string): string {
  let end = text.length;
  while (end > 0 && /[`*\\\s]/.test(text[end - 1])) end--;
  return text.slice(0, end);
}

/** 去掉回答里的标记；question 为 null 表示没有标记，空字符串表示有标记但没写问题 */
export function takeUnansweredMark(content: string): { content: string; question: string | null } {
  if (!MARK.test(content)) return { content, question: null };
  let question = '';
  const joined = content.replace(MULTILINE_MARK, (mark) => mark.replace(/\n/g, ' '));
  const lines = joined.split('\n').map((line) => {
    let kept = '';
    let rest = line;
    for (let i = 0; ; i++) {
      const mark = MARK.exec(rest);
      if (!mark) return kept + rest;
      kept += trimDecoration(rest.slice(0, mark.index));
      rest = rest.slice(mark.index + mark[0].length);
      const end = MARK_END.exec(rest);
      const text = end ? rest.slice(0, end.index) : rest;
      question ||= text.replace(/^\s*[:：]/, '').replace(/\s+/g, ' ').trim();
      if (!end || i === MARKS_PER_LINE) return kept;
      rest = rest.slice(end.index + end[0].length).replace(/^[`*]{1,3}/, '');
    }
  });
  const text = lines.join('\n').trim();
  // 只剩引用、列表或代码块的符号时等于没有回答
  return { content: /[\p{L}\p{N}]/u.test(text) ? text : '', question };
}

/** 模型只写了标记时发给对方的话 */
export function unsureReply(question: string): string {
  return /\p{Script=Han}/u.test(question) ? '这个问题我暂时不清楚。' : 'Sorry, I’m not sure about that.';
}

export async function recordUnanswered(botId: string, question: string): Promise<void> {
  const text = Array.from(question.replace(/\s+/g, ' ').trim()).slice(0, QUESTION_CHARS).join('');
  const key = tokenize(text).join(' ');
  if (!key) return;
  // 只有标点和大小写不同的算同一个问题
  const id = createHash('sha256').update(key).digest('hex').slice(0, 32);
  await db.execute(
    `INSERT INTO bot_unanswered (bot_id, id, question, last_at) VALUES (?, ?, ?, ?) ${
      getSqlDialect() === 'mysql'
        ? 'ON DUPLICATE KEY UPDATE times = times + 1, last_at = VALUES(last_at)'
        : 'ON CONFLICT(bot_id, id) DO UPDATE SET times = bot_unanswered.times + 1, last_at = excluded.last_at'
    }`,
    [botId, id, text, Date.now()],
  );
  // 忽略的不清理，否则会重新出现
  const [oldest] = await db.query<{ last_at: number }>(
    `SELECT last_at FROM bot_unanswered WHERE bot_id = ? AND hidden = 0 ORDER BY last_at DESC LIMIT 1 OFFSET ${KEEP - 1}`,
    [botId],
  );
  if (oldest) {
    await db.execute('DELETE FROM bot_unanswered WHERE bot_id = ? AND hidden = 0 AND last_at < ?', [botId, oldest.last_at]);
  }
}

/** 问得多的排前面 */
export async function listUnanswered(botId: string): Promise<UnansweredQuestion[]> {
  const rows = await db.query<{ id: string; question: string; times: number; last_at: number }>(
    'SELECT id, question, times, last_at FROM bot_unanswered WHERE bot_id = ? AND hidden = 0 ORDER BY times DESC, last_at DESC',
    [botId],
  );
  return rows.map((r) => ({ id: r.id, question: r.question, times: Number(r.times), lastAt: Number(r.last_at) }));
}

/** 忽略后再有人问也不出现 */
export async function hideUnanswered(botId: string, id: string): Promise<void> {
  await db.execute('UPDATE bot_unanswered SET hidden = 1 WHERE bot_id = ? AND id = ?', [botId, id]);
}

/** 把答案写进名为 name 的资料，没有就新建；资料放不下时返回 false */
export async function answerUnanswered(
  botId: string,
  id: string,
  input: z.infer<typeof AnswerSchema>,
  name: string,
): Promise<boolean> {
  // 前后留空行，每个问答单独成块
  const entry = `问：${input.question}\n答：${input.answer}`;
  const target = (await listDocuments(botId)).findLast(
    (d) => d.name === name && d.chars + entry.length + 2 <= KNOWLEDGE_LIMITS.charsPerDocument,
  );
  const saved = target
    ? await appendToDocument(botId, target, `\n\n${entry}`)
    : await saveDocument(botId, { name, content: entry });
  if (!saved) return false;
  await db.execute('DELETE FROM bot_unanswered WHERE bot_id = ? AND id = ?', [botId, id]);
  return true;
}
