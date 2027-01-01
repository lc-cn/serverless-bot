# “转给它”的考试

转来的通知认错日期，用户就会误事，所以先考过再放出来：300 条通知，**日期认错和漏掉的合计不超过 1 条**。拿不准来问用户的不算错。没列成一件、但明说了“原文还写到某天”的，也不算漏，单独数出来；说的得是那一天才行。

脚本认不准的由人逐条看，办法在考之前定好：只按日期配上的，列出来的不是那件事，算漏；脚本说漏、其实列了那件事而且日期对的，不算漏。成绩要把脚本的数和逐条看过的数都写出来，按后一个算。

题目由三个没看过代码的子 agent 出，日期用程序核对过；60 条以截图来考。

- `questions.json`：第三套（G 学校、H 大学、J 上班和生活）。2027-01-01 用内置的 Haiku 5.5 考过一次，300 条里日期错 1 处、一件没漏，刚好通过，转通知因此打开。多列 88 条，多是零碎提醒，也有重复的。考后在程序里去掉了 10 行重复（只动合并，没动提示和读法）：用旧回答逐行核对，去掉的都是另一行的重复，没有多错、多漏，所以没有重考。真读过两遍的只有这一套，规则也是看着它改的，所以只说明没改坏；其中几件从“确定”变成“问他”。那一处之后也改了，所以这套也不能再用来考。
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

## 什么时候要重考

换了模型，或者改了问 AI 的提示、读几遍、怎么合并，要另出 300 条没见过的题再考。只在合并里去重复的，可以改用旧回答核对：少掉的每一行都要看过，确是重复，日期错和漏都不能变多。没通过就把 `src/lib/assistant/notes/config.ts` 的 `NOTICE_READY` 改回 `false`，并拿掉帮助页 `docs/help/{zh-CN,en}/assistant.md` 里“转通知给它”一节，再运行 `pnpm embed`。
