import { z } from 'zod';
import type { NoticeItem } from '../settings';
import { pickItems } from './fields';

/** GitHub、表单和其他软件发来的消息。页面和服务器都用，不要引用服务器的东西 */

export const HOOK_READY: boolean = true;

export const HOOK_APPS = ['github', 'gitee', 'jinshuju', 'feishu', 'other'] as const;
export type HookApp = (typeof HOOK_APPS)[number];

/** 仓库里的哪些事要发 */
export const REPO_EVENTS = ['release', 'issue', 'pull', 'build', 'push'] as const;
export type RepoEvent = (typeof REPO_EVENTS)[number];
/** Gitee 没有构建的消息 */
export const eventsFor = (app: 'github' | 'gitee'): readonly RepoEvent[] => (app === 'gitee' ? REPO_EVENTS.filter((x) => x !== 'build') : REPO_EVENTS);

export const MAX_FIELDS = 30;
/** 要发的一项。key 是它在收到的内容里的位置，label 是主人起的名字 */
export type ChosenField = { key: string; label: string; personal?: boolean };

export const HookConfigSchema = z.object({
  app: z.enum(HOOK_APPS).default('github'),
  /** GitHub 和 Gitee 用 */
  events: z.array(z.enum(REPO_EVENTS)).max(REPO_EVENTS.length).default(['release', 'issue', 'pull', 'build']),
  /** 表单和其他软件用。空的表示还没选 */
  fields: z.array(z.object({ key: z.string().min(1).max(200), label: z.string().trim().max(40), personal: z.boolean().optional() })).max(MAX_FIELDS).default([]),
});
export type HookConfig = z.infer<typeof HookConfigSchema>;
export const HOOK_DEFAULTS: HookConfig = HookConfigSchema.parse({});

export const isRepo = (app: HookApp): app is 'github' | 'gitee' => app === 'github' || app === 'gitee';
/** 收到的先不发：表单要等主人选好发哪几项 */
export const needsFields = ({ app, fields }: HookConfig): boolean => (app === 'jinshuju' || app === 'feishu') && !fields.length;

/** 还没收到过真的时，预览和试发用的例子 */
export function hookSample({ app, events, fields }: HookConfig, zh: boolean): NoticeItem[] {
  const say = (a: string, b: string) => (zh ? a : b);
  if (isRepo(app)) {
    const site = `https://${app}.com/demo/shop`;
    const event = eventsFor(app).find((x) => events.includes(x)) ?? 'release';
    const samples: Record<RepoEvent, NoticeItem> = {
      release: { title: say('demo/shop 发布了 v1.2.0', 'demo/shop released v1.2.0'), url: `${site}/releases/tag/v1.2.0` },
      issue: { title: say('demo/shop 有新问题 #12：付款后没有跳转', 'demo/shop new issue #12: no redirect after payment'), url: `${site}/issues/12` },
      pull: { title: say('demo/shop 有新的合并请求 #13：修好付款页', 'demo/shop new pull request #13: fix the payment page'), url: `${site}/pull/13` },
      build: { title: say('demo/shop 构建失败：测试', 'demo/shop build failed: tests'), url: `${site}/actions/runs/1` },
      push: { title: say('demo/shop 的 main 有 2 次新提交', 'demo/shop main has 2 new commits'), url: `${site}/commits/main` },
    };
    return [samples[event]];
  }
  if (fields.length) return pickItems(fields.map(({ key, personal }) => ({ key, value: personal ? '13800138000' : say('（填的内容）', '(what they filled in)') })), fields, zh)!;
  if (app === 'other') return [{ title: say('备份完成', 'Backup finished'), lines: [{ value: say('用了 3 分钟', 'Took 3 minutes') }] }];
  return [{ title: say('姓名：小明', 'Name：Tom'), lines: [{ label: say('报名课程', 'Course'), value: say('周末绘画班', 'Weekend painting') }] }];
}
