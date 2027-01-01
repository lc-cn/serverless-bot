import type { NoticeItem } from '../settings';
import type { RepoEvent } from './config';
import { isObject } from './fields';

/** GitHub 和 Gitee 的仓库里发生的事，写成一句话 */

/** items：要发的；event：是哪一类，主人没选的不发；ping：接通测试；null：这种事我们不管，例如改了标签 */
export type RepoNews = { event: RepoEvent; items: NoticeItem[] } | { ping: true } | null;

type Json = Record<string, unknown>;
const obj = (x: unknown): Json => (isObject(x) ? x : {});
const str = (x: unknown): string => (typeof x === 'string' ? x.trim() : typeof x === 'number' ? String(x) : '');
const firstLine = (x: unknown) => str(x).split('\n', 1)[0].trim();
const link = (x: unknown) => (str(x) ? { url: str(x) } : {});
const MAX_COMMITS = 5;

function pushed(body: Json, repo: string, zh: boolean): RepoNews {
  const branch = str(body.ref).replace(/^refs\/heads\//, '');
  const commits = (Array.isArray(body.commits) ? body.commits : []).map(obj);
  // 删分支、推标签没有新提交
  if (!str(body.ref).startsWith('refs/heads/') || body.deleted === true || !commits.length) return null;
  const count = Number(body.total_commits_count) || commits.length;
  const lines = commits.slice(0, MAX_COMMITS).flatMap((c) => (firstLine(c.message) ? [{ value: `- ${firstLine(c.message)}` }] : []));
  if (count > lines.length) lines.push({ value: zh ? `一共 ${count} 次` : `${count} in total` });
  return { event: 'push', items: [{ title: zh ? `${repo} 的 ${branch} 有 ${count} 次新提交` : `${repo} ${branch} has ${count} new commit${count > 1 ? 's' : ''}`, ...link(body.compare), lines }] };
}

const numbered = (x: Json) => `#${str(x.number) || str(x.iid)}${zhColon(str(x.title))}`;
const zhColon = (title: string) => (title ? `：${title}` : '');

const opened = (event: 'issue' | 'pull', repo: string, x: Json, zh: boolean): RepoNews => ({
  event,
  items: [{ title: `${repo} ${event === 'issue' ? (zh ? '有新问题' : 'new issue') : zh ? '有新的合并请求' : 'new pull request'} ${numbered(x)}`, ...link(x.html_url) }],
});
const merged = (repo: string, x: Json, zh: boolean): RepoNews => ({ event: 'pull', items: [{ title: `${repo} ${zh ? '合并了' : 'merged'} ${numbered(x)}`, ...link(x.html_url) }] });

export function readGitHub(event: string, input: unknown, zh: boolean): RepoNews {
  const body = obj(input);
  const repo = str(obj(body.repository).full_name) || str(obj(body.organization).login) || 'GitHub';
  const action = str(body.action);
  if (event === 'ping') return { ping: true };
  if (event === 'push') return pushed(body, repo, zh);
  if (event === 'release') {
    // 发一个版本会来 created、published、released 几条，只认一条
    if (action !== 'published') return null;
    const release = obj(body.release);
    const tag = str(release.tag_name);
    const name = str(release.name);
    const early = release.prerelease === true ? (zh ? '（测试版）' : ' (pre-release)') : '';
    return { event: 'release', items: [{ title: `${repo} ${zh ? '发布了' : 'released'} ${tag}${early}${name && name !== tag ? `：${name}` : ''}`, ...link(release.html_url) }] };
  }
  if (event === 'issues') return action === 'opened' ? opened('issue', repo, obj(body.issue), zh) : null;
  if (event === 'pull_request') {
    const pull = obj(body.pull_request);
    if ((action === 'opened' && pull.draft !== true) || action === 'ready_for_review') return opened('pull', repo, pull, zh);
    return action === 'closed' && pull.merged === true ? merged(repo, pull, zh) : null;
  }
  if (event === 'workflow_run') {
    const run = obj(body.workflow_run);
    if (action !== 'completed' || !['failure', 'timed_out', 'startup_failure'].includes(str(run.conclusion))) return null;
    const lines = [
      { label: zh ? '分支' : 'Branch', value: str(run.head_branch) },
      { label: zh ? '提交' : 'Commit', value: firstLine(obj(run.head_commit).message) },
    ].filter((x) => x.value);
    return { event: 'build', items: [{ title: `${repo} ${zh ? '构建失败' : 'build failed'}${zhColon(str(run.name))}`, ...link(run.html_url), lines }] };
  }
  return null;
}

export function readGitee(event: string, input: unknown, zh: boolean): RepoNews {
  const body = obj(input);
  const about = { ...obj(body.project), ...obj(body.repository) };
  const repo = str(about.full_name) || str(about.path_with_namespace) || 'Gitee';
  const action = str(body.action);
  const kind = `${event} ${str(body.hook_name)}`.toLowerCase();
  if (kind.includes('tag')) {
    const tag = str(body.ref).replace(/^refs\/tags\//, '');
    if (!tag || body.deleted === true) return null;
    return { event: 'release', items: [{ title: `${repo} ${zh ? '有新标签' : 'new tag'} ${tag}`, ...link(about.html_url) }] };
  }
  if (kind.includes('push')) return pushed(body, repo, zh);
  if (kind.includes('issue')) return action === 'open' ? opened('issue', repo, { ...body, ...obj(body.issue) }, zh) : null;
  if (kind.includes('merge')) {
    const pull = { ...body, ...obj(body.pull_request) };
    if (action === 'open') return opened('pull', repo, pull, zh);
    return action === 'merge' ? merged(repo, pull, zh) : null;
  }
  return null;
}
