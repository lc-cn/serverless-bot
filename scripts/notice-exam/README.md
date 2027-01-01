# “转给它”的考试

转来的通知认错日期，用户就会误事，所以先考过再放出来：300 条通知，**日期认错和漏掉的合计不超过 1 条**。拿不准来问用户的不算错。

题目由三个没看过代码的子 agent 出，日期用程序核对过；60 条以截图来考。每个域（A 学校、B 大学、C 上班和生活）前 50 条用来改过提示，后 50 条没有。

## 怎么考

需要一个能用的模型密钥（内置 AI 用的那个就行），和能上网的机器。全部约 300 次请求，输入约 40 万 token、输出约 6 万 token，用 Haiku 5.5 不到 1 美元。

```sh
pnpm install
npx --yes esbuild@0.28.2 scripts/notice-exam/run.ts --bundle --platform=node --format=esm --tsconfig=tsconfig.json --outfile=/tmp/notice-exam.mjs \
  --banner:js="import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);"
node scripts/notice-exam/shots.mjs scripts/notice-exam/questions.json /tmp/shots    # 要有 playwright 和中文字体
EXAM_KEY=… EXAM_MODEL=claude-haiku-5-5 node /tmp/notice-exam.mjs ask scripts/notice-exam/questions.json /tmp/shots /tmp/answers.json
node /tmp/notice-exam.mjs score scripts/notice-exam/questions.json /tmp/answers.json
```

密钥只放在环境变量里，不写进文件。要考用户实际会用的那个模型；换模型要重新考。

## 通过以后

1. `src/lib/assistant/notes/config.ts` 里把 `NOTICE_READY` 改成 `true`。
2. 帮助页 `docs/help/{zh-CN,en}/assistant.md` 在“记东西”前面加一节，再运行 `pnpm embed`：

> **转通知给它**
> 把学校、公司、物业的通知转给它，或发一张截图、一个网址，它会列出要做什么、哪天截止。点一下“都设好”，到时候它叫你；截止的事默认前一天晚上 8 点叫，要参加的提前 1 小时。
> 只想要几件，说“只要 1 和 3”。写得不清楚的日期它会问你，不会猜。设好之前什么都不会存。
> 微信里的通知，截图或复制文字发给它。PDF 和 Word 还看不了，请截图。

> **Forward it a notice**
> Forward a notice from school, work or your building, or send a screenshot or a link. It lists what you need to do and by when. Tap “Set all” and it reminds you: at 8 pm the evening before a deadline, or an hour before something you attend.
> Want only some? Say “only 1 and 3”. If a date is unclear it asks instead of guessing. Nothing is saved until you tap.
> It cannot read PDF or Word files yet. Send a screenshot instead.
