# “转给它”的考试

转来的通知认错日期，用户就会误事，所以先考过再放出来：300 条通知，**日期认错和漏掉的合计不超过 1 条**。拿不准来问用户的不算错。没列成一件、但明说了“原文还写到某天”的，也不算漏，单独数出来；说的得是那一天才行。

脚本认不准的由人逐条看，办法在考之前定好：只按日期配上的，列出来的不是那件事，算漏；脚本说漏、其实列了那件事而且日期对的，不算漏。成绩要把脚本的数和逐条看过的数都写出来，按后一个算。

题目由三个没看过代码的子 agent 出，日期用程序核对过；60 条以截图来考。

- `questions.json`：考卷（G 学校、H 大学、J 上班和生活）。没有拿来改过代码和提示，只考一次；考过就并进练习卷，另出一套。
- `practice.json`：考过的两套（A、B、C 和 D、E、F）。2027-01-01 各考过一次，都没通过：第一套错 3 处，第二套脚本判漏 7 件，逐条看实际错 4 件。之后都照着改过，再考不算数，只用来看改动有没有弄坏别的。

## 怎么考

需要一个能用的模型密钥（内置 AI 用的那个就行），和能上网的机器。和用户用的时候一样，每条读两遍，约 600 次请求，输入约 80 万 token、输出约 23 万 token，用 Haiku 5.5 约 0.2 美元。

```sh
pnpm install
npx --yes esbuild@0.28.2 scripts/notice-exam/run.ts --bundle --platform=node --format=cjs --tsconfig=tsconfig.json --outfile=/tmp/notice-exam.cjs
node scripts/notice-exam/shots.mjs scripts/notice-exam/questions.json /tmp/shots    # 要有 playwright 和中文字体
EXAM_KEY=… EXAM_MODEL=claude-haiku-5-5 node /tmp/notice-exam.cjs ask scripts/notice-exam/questions.json /tmp/shots /tmp/answers.json
node /tmp/notice-exam.cjs score scripts/notice-exam/questions.json /tmp/answers.json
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
