// 只看旧回答，不花钱：两遍合起来以后，哪些是只有一遍列了的，是不是同一件事列了两行。
// 打包同 run.ts；node /tmp/repeats.cjs 题目.json[,题目2.json] 回答.json …
import { readFileSync } from 'node:fs';
import { joinEntries } from '../../src/lib/assistant/notes/join';
import { joinEntries as joinOld } from './join-old';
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
const count = { 合并: 0, 旧行数: 0, 新行数: 0, 少了: 0, 各漏一件: 0, 旧的丢: 0, 新的丢: 0 };
for (const q of asked) {
  const notice: Notice = { source: q.shot ? '' : q.text, images: q.shot ? [{ mediaType: 'image/png', data: '' }] : [], own: q.own ?? '', sentAt: q.sent ? at(q.sent) : null, zone: ZONE, now: at(q.now), zh: true };
  const lists = answers.flatMap((a) => a[q.id] ?? []).map((text) => readOutput(text, notice)?.list.entries).filter((x): x is Entry[] => Boolean(x));
  for (let i = 0; i + 1 < lists.length; i++)
    for (let j = i + 1; j < lists.length; j++) {
      const [old, now] = [joinOld(lists[i], lists[j]), joinEntries(lists[i], lists[j])];
      count.合并++;
      count.旧行数 += old.length;
      count.新行数 += now.length;
      const [x, y] = [old, now].map((l) => l.map((e) => JSON.stringify(e)));
      if (x.join() === y.join()) continue;
      count.少了 += old.length - now.length;
      console.log(`${q.id} ${old.length}→${now.length}\n - ${old.filter((_, k) => !y.includes(x[k])).map(line).join('；')}\n + ${now.filter((_, k) => !x.includes(y[k])).map(line).join('；')}`);
    }
  // 假想每遍各漏一件不同的：合起来不能少
  const reads = lists.flatMap((one, i) => lists.map((two, j) => [one, two, i === j] as const));
  for (const [one, two, itself] of reads)
    for (let i = 0; i < one.length; i++)
      for (let j = 0; j < two.length; j++) {
        if (itself ? i === j : one.length !== two.length || i === j || joinOld([one[i]], [two[j]]).length < 2) continue;
        const [a, b] = [one.filter((_, k) => k !== j), two.filter((_, k) => k !== i)];
        count.各漏一件++;
        const whole = Math.max(one.length, two.length);
        const [o, n] = [joinOld(a, b).length, joinEntries(a, b).length];
        if (o < whole) count.旧的丢++;
        if (n < whole) count.新的丢++;
        if (n < o) console.log(`${q.id} 各漏一件时少：${one.map(line).join('；')} ｜ ${two.map(line).join('；')} ｜ 得到 ${joinEntries(a, b).map(line).join('；')}`);
      }
}
console.log(count);
