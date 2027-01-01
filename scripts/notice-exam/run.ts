// 考“转给它”认日期认得准不准：300 条通知，日期认错或漏掉的合计不超过 1 条才打开 NOTICE_READY。
// 拿不准来问他的不算错。题目在 questions.json，shot 是 true 的以截图来考（先运行 shots.mjs 生成图片）。
//
// 打包：npx esbuild scripts/notice-exam/run.ts --bundle --platform=node --format=cjs --tsconfig=tsconfig.json --outfile=/tmp/notice-exam.cjs
// 考试：EXAM_KEY=… EXAM_MODEL=claude-haiku-5-5 node /tmp/notice-exam.cjs ask 题目.json 图片目录 回答.json
//       EXAM_BUILT_IN=模型编号 时用本站内置 AI 的密钥：要在服务器的容器里运行，密钥只在这个进程里，不打印、不落盘
//       其他厂商再加 EXAM_PROTOCOL=openai、EXAM_URL=…。断了再运行会接着考
// 打分：node /tmp/notice-exam.cjs score 题目.json 回答.json；分两次问的，两份回答都写上就合起来打
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { datesIn, plain } from '../../src/lib/assistant/notes/dates';
import type { Entry } from '../../src/lib/assistant/notes/list';
import { MAX_TOKENS, promptFor, readOutput, type Notice } from '../../src/lib/assistant/notes/prompt';
import { getLlmAdapterByProtocol } from '../../src/llm/registry';
import type { LlmChatResult } from '../../src/llm/types';
import type { ManagedChatRequest } from '../../src/lib/billing/managed-chat';
import { zonedTime } from '../../src/lib/shared/schedule-time';

type Question = { id: string; now: string; sent: string | null; own: string | null; shot: boolean; text: string; expect: { words: string[]; dates: string[]; time: string | null; kind: 'by' | 'at' }[]; ask: boolean };
const ZONE = 'Asia/Shanghai';
const AT_ONCE = Number(process.env.EXAM_AT_ONCE) || 8;
const at = (x: string) => zonedTime(x.slice(0, 10), x.slice(11, 16), ZONE)!;

function noticeOf(q: Question, images = ''): Notice {
  const image = q.shot && images ? [{ mediaType: 'image/png' as const, data: readFileSync(join(images, `${q.id}.png`)).toString('base64') }] : [];
  return { source: image.length ? '' : q.text, images: image, own: q.own ?? '', sentAt: q.sent ? at(q.sent) : null, zone: ZONE, now: at(q.now), zh: true };
}

type Chat = (request: ManagedChatRequest) => Promise<LlmChatResult>;

/** 和用户用的时候走同一条路：同一个模型、同样的长度上限 */
async function builtIn(id: string): Promise<Chat> {
  const { getManagedLlmSettings } = await import('../../src/lib/billing/managed-llm-settings');
  const { callManagedModel } = await import('../../src/lib/billing/managed-chat');
  const settings = await getManagedLlmSettings();
  const model = settings.models.find((m) => m.enabled && (m.id === id || m.upstreamModel === id));
  if (!settings.enabled || !settings.apiKey || !model) throw new Error(`内置 AI 没开，或者没有这个模型。有：${settings.models.filter((m) => m.enabled).map((m) => m.upstreamModel)}`);
  console.log(`内置 AI：${model.upstreamModel}，一次最多回 ${Math.min(MAX_TOKENS, settings.maxOutputTokens)} token`);
  return (request) => callManagedModel(settings, model, { ...request, maxTokens: Math.min(MAX_TOKENS, settings.maxOutputTokens) });
}

async function ask(questions: Question[], images: string, out: string) {
  const answers: Record<string, string[]> = existsSync(out) ? JSON.parse(readFileSync(out, 'utf8')) : {};
  const todo = questions.filter((q) => !(q.id in answers));
  const { EXAM_KEY, EXAM_MODEL = 'claude-haiku-5-5', EXAM_PROTOCOL = 'anthropic', EXAM_URL = 'https://api.anthropic.com', EXAM_BUILT_IN } = process.env;
  if (!EXAM_KEY && !EXAM_BUILT_IN) throw new Error('没有 EXAM_KEY');
  const chat: Chat = EXAM_BUILT_IN ? await builtIn(EXAM_BUILT_IN) : (request) => getLlmAdapterByProtocol(EXAM_PROTOCOL as 'anthropic').chat({ ...request, apiKey: EXAM_KEY!, baseUrl: EXAM_URL, model: EXAM_MODEL });
  const used = { inputTokens: 0, outputTokens: 0 };
  const work = async () => {
    for (let q = todo.shift(); q; q = todo.shift()) {
      const notice = noticeOf(q, images);
      try {
        // 和用户用的时候一样，同一条读两遍
        const results = await Promise.all([false, true].map((again) => promptFor(notice, again)).map(({ system, user }) => chat({
          maxTokens: MAX_TOKENS, timeoutMs: 60_000, ...(EXAM_BUILT_IN || EXAM_PROTOCOL === 'anthropic' ? { reasoningEffort: 'low' as const } : {}),
          messages: [{ role: 'system', content: system }, { role: 'user', content: user, ...(notice.images.length ? { images: notice.images } : {}) }],
        })));
        answers[q.id] = results.map((r) => r.content);
        for (const r of results) {
          used.inputTokens += r.usage?.inputTokens ?? 0;
          used.outputTokens += r.usage?.outputTokens ?? 0;
        }
        writeFileSync(out, JSON.stringify(answers, null, 1));
      } catch (e) {
        console.log(q.id, '没问成', e instanceof Error ? e.message.slice(0, 200) : e);
      }
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, work));
  console.log(`答了 ${Object.keys(answers).length} / ${questions.length}`, used);
}

type Expect = Question['expect'][number];
/** 日期对得上；来问他的，给出的几天里有对的，或者没给 */
const fitting = (e: Expect, x: Entry) => !e.dates.length || (x.ask ? !x.ask.days.length || x.ask.days.some((d) => e.dates.includes(d)) : e.dates.includes(x.day ?? ''));
const flat = (x: string) => x.replace(/\s/g, '').toLowerCase();
const namedBy = (e: Expect, x: Entry) => e.words.some((w) => flat(`${x.what}${x.ask?.words ?? ''}`).includes(flat(w)));

function score(questions: Question[], answers: Record<string, string | string[]>) {
  const bad: string[] = [];
  const look: string[] = [];
  const count = { 题: 0, 事项: 0, 对: 0, 问他: 0, 提到没列: 0, 日期错: 0, 漏: 0, 时间错: 0, 多列: 0, 没答: 0, 该问没问: 0 };
  for (const q of questions) {
    if (!(q.id in answers)) {
      count.没答++;
      continue;
    }
    count.题++;
    // 打分时有没有图不影响：看图的题不拿原文核对，和真实情况一样
    const notice = noticeOf(q);
    const read = readOutput(answers[q.id], q.shot ? { ...notice, source: '' , images: [{ mediaType: 'image/png', data: '' }] } : notice);
    if (!read) {
      count.漏 += q.expect.length || 1;
      bad.push(`${q.id} 不是 JSON：${[answers[q.id]].flat()[0].slice(0, 100)}`);
      continue;
    }
    const { entries, more, past } = read.list;
    const free = new Set(entries);
    const show = () => JSON.stringify(entries.map((e) => [e.what, e.day, e.time, e.ask]));
    const dated = (e: Expect, x: string) => datesIn(plain(x), (q.sent ?? q.now).slice(0, 10)).some((f) => f.days.some((d) => e.dates.includes(d)));
    const fitsIn = (e: Expect) => [...free].some((x) => fitting(e, x) && namedBy(e, x));
    // 先配日期对得上的：一条里带着别件事的名字时，不会被别件事抢走，一处错不算成两处
    for (const e of [...q.expect].sort((a, b) => Number(fitsIn(b)) - Number(fitsIn(a)))) {
      count.事项++;
      const fits = (x: Entry) => fitting(e, x);
      const named = [...free].filter((x) => namedBy(e, x));
      const found = named.find(fits) ?? named[0] ?? [...free].find((x) => e.dates.length > 0 && (x.day !== null || Boolean(x.ask?.days.length)) && fits(x));
      if (!found) {
        if (more.some((x) => dated(e, x) || e.words.some((w) => x.includes(w))) || past.some((p) => e.words.some((w) => p.includes(w)))) {
          count.提到没列++;
          look.push(`${q.id} 没列“${e.words[0]}”${e.dates}，只提了 ${[...more, ...past]}`);
        } else {
          count.漏++;
          bad.push(`${q.id} 漏了“${e.words[0]}” ${e.dates}\n     列了 ${show()}`);
        }
        continue;
      }
      if (!named.length) look.push(`${q.id} “${e.words[0]}”是按日期配上“${found.what}”的，看看是不是同一件`);
      free.delete(found);
      if (found.ask) count.问他++;
      else if (!fits(found)) {
        count.日期错++;
        bad.push(`${q.id} 日期错“${e.words[0]}” 应是 ${e.dates}，写成 ${found.day}\n     列了 ${show()}`);
        continue;
      } else {
        if (q.ask && e.dates.length > 1) {
          count.该问没问++;
          look.push(`${q.id} 有歧义，没问就定了“${found.what}” ${found.day}（可以是 ${e.dates}）`);
        }
        count.对++;
      }
      const same = (a: string | null) => (a === '24:00' ? '23:59' : a);
      if (same(found.time) !== same(e.time)) {
        count.时间错++;
        look.push(`${q.id} 时间“${found.what}” 应是 ${e.time}，写成 ${found.time}`);
      }
    }
    count.多列 += free.size;
    if (free.size) look.push(`${q.id} 多列了 ${JSON.stringify([...free].map((x) => [x.what, x.day, x.ask?.words]))}`);
  }
  console.log(['【日期错或漏掉】', ...bad, '', '【不影响通过，看一眼】', ...look, ''].join('\n'));
  console.log(count);
  console.log(count.没答 ? '没考完' : count.日期错 + count.漏 <= 1 ? '通过' : '没通过');
}

const [mode, file, ...rest] = process.argv.slice(2);
const questions: Question[] = JSON.parse(readFileSync(file, 'utf8'));
async function main() {
  if (mode === 'ask') await ask(questions, rest[0], rest[1]);
  else if (mode === 'score') {
    const papers: Record<string, string | string[]>[] = rest.map((f) => JSON.parse(readFileSync(f, 'utf8')));
    score(questions, Object.fromEntries(questions.filter((q) => papers.every((p) => q.id in p)).map((q) => [q.id, papers.flatMap((p) => p[q.id])])));
  }
  // 只看问 AI 的话，不花钱
  else if (mode === 'prompts') writeFileSync(rest[0], JSON.stringify(questions.map((q) => ({ id: q.id, ...promptFor(noticeOf(q)) })), null, 1));
  else console.log('ask、score 或 prompts');
}
// 数据库连接会让进程一直不退
main().then(() => process.exit(0), (e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
