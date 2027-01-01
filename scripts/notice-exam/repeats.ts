// 只看旧回答，不花钱：两遍合起来以后，哪些是只有一遍列了的，是不是同一件事列了两行。
// 打包同 run.ts；node /tmp/repeats.cjs 题目.json[,题目2.json] 回答.json …
import { readFileSync } from 'node:fs';
import { joinEntries } from '../../src/lib/assistant/notes/join';
import type { Entry } from '../../src/lib/assistant/notes/list';
import { readOutput, type Notice } from '../../src/lib/assistant/notes/prompt';
import { zonedTime } from '../../src/lib/shared/schedule-time';

type Question = { id: string; now: string; sent: string | null; own: string | null; shot: boolean; text: string };
const ZONE = 'Asia/Shanghai';
const at = (x: string) => zonedTime(x.slice(0, 10), x.slice(11, 16), ZONE)!;
const [questions, ...papers] = process.argv.slice(2);
const asked: Question[] = questions.split(',').flatMap((f) => JSON.parse(readFileSync(f, 'utf8')));
const answers: Record<string, string | string[]>[] = papers.map((f) => JSON.parse(readFileSync(f, 'utf8')));
const line = (e: Entry) => `${e.what}@${(e.day ?? (e.ask ? `?${e.ask.days.map((d) => d.slice(5))}` : '-')).replace(/^20\d\d-/, '')}${e.time ? ` ${e.time}` : ''}`;
let [notices, all, extra] = [0, 0, 0];
for (const q of asked) {
  const notice: Notice = { source: q.shot ? '' : q.text, images: q.shot ? [{ mediaType: 'image/png', data: '' }] : [], own: q.own ?? '', sentAt: q.sent ? at(q.sent) : null, zone: ZONE, now: at(q.now), zh: true };
  const lists = answers.flatMap((a) => a[q.id] ?? []).map((text) => readOutput(text, notice)?.list.entries).filter((x): x is Entry[] => Boolean(x));
  for (let i = 0; i + 1 < lists.length; i++)
    for (let j = i + 1; j < lists.length; j++) {
      const joined = joinEntries(lists[i], lists[j]);
      const more = joined.length - Math.max(lists[i].length, lists[j].length);
      notices++;
      all += joined.length;
      if (!more) continue;
      extra += more;
      console.log(`${q.id} +${more}\n 1 ${lists[i].map(line).join('；')}\n 2 ${lists[j].map(line).join('；')}`);
    }
}
console.log({ notices, all, extra });
