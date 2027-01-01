import { expect, it } from 'vitest';
import { parseBody, readBody } from './body';
import { HOOK_DEFAULTS, hookSample, HOOK_APPS } from './config';
import { pickItems, rawOf, readFields, readRaw } from './fields';
import { readKnown } from './known';
import { readGitee, readGitHub } from './repo';

/** 认各家的格式。金数据的样子照它的说明写，没有见过真的 */

const repository = { full_name: 'demo/shop', html_url: 'https://github.com/demo/shop' };
const titles = (x: unknown) => (x && typeof x === 'object' && 'items' in x ? (x as { items: { title: string }[] }).items.map((i) => i.title) : x);

it('GitHub：该发的写成一句话，同一件事的几条只认一条', () => {
  const gh = (event: string, body: object) => titles(readGitHub(event, { repository, ...body }, true));
  const release = { tag_name: 'v2', name: '大更新', html_url: 'https://github.com/demo/shop/releases/tag/v2' };
  expect(gh('ping', {})).toEqual({ ping: true });
  expect(gh('release', { action: 'published', release })).toEqual(['demo/shop 发布了 v2：大更新']);
  for (const action of ['created', 'released', 'edited']) expect(gh('release', { action, release })).toBeNull();
  expect(gh('issues', { action: 'opened', issue: { number: 3, title: '打不开' } })).toEqual(['demo/shop 有新问题 #3：打不开']);
  expect(gh('issues', { action: 'labeled', issue: {} })).toBeNull();
  const pull = { number: 4, title: '修好', draft: false, merged: false };
  expect(gh('pull_request', { action: 'opened', pull_request: pull })).toEqual(['demo/shop 有新的合并请求 #4：修好']);
  expect(gh('pull_request', { action: 'opened', pull_request: { ...pull, draft: true } })).toBeNull();
  expect(gh('pull_request', { action: 'closed', pull_request: pull })).toBeNull();
  expect(gh('pull_request', { action: 'closed', pull_request: { ...pull, merged: true } })).toEqual(['demo/shop 合并了 #4：修好']);
  const run = { name: '测试', head_branch: 'main', conclusion: 'failure', head_commit: { message: '改\n细节' } };
  expect(readGitHub('workflow_run', { repository, action: 'completed', workflow_run: run }, true)).toMatchObject({ event: 'build', items: [{ title: 'demo/shop 构建失败：测试', lines: [{ value: 'main' }, { value: '改' }] }] });
  expect(gh('workflow_run', { action: 'completed', workflow_run: { ...run, conclusion: 'success' } })).toBeNull();
  const commits = Array.from({ length: 7 }, (_, i) => ({ message: `第${i}次\n说明` }));
  expect(readGitHub('push', { repository, ref: 'refs/heads/main', commits }, true)).toMatchObject({ event: 'push', items: [{ title: 'demo/shop 的 main 有 7 次新提交', lines: [{ value: '- 第0次' }, {}, {}, {}, {}, { value: '一共 7 次' }] }] });
  expect(gh('push', { ref: 'refs/tags/v1', commits })).toBeNull();
  expect(gh('push', { ref: 'refs/heads/x', deleted: true, commits: [] })).toBeNull();
  for (const odd of [null, [], 'x', { action: {}, issue: 5 }]) expect(() => readGitHub('issues', odd, true)).not.toThrow();
});

it('Gitee：标签、问题、合并请求和推送', () => {
  const gitee = (event: string, body: object) => titles(readGitee(event, { repository, ...body }, true));
  expect(gitee('Tag Push Hook', { ref: 'refs/tags/v1', created: true, deleted: false })).toEqual(['demo/shop 有新标签 v1']);
  expect(gitee('Issue Hook', { action: 'open', issue: { number: 'I1AB', title: '打不开' } })).toEqual(['demo/shop 有新问题 #I1AB：打不开']);
  expect(gitee('Merge Request Hook', { action: 'open', pull_request: { number: 2, title: '修' } })).toEqual(['demo/shop 有新的合并请求 #2：修']);
  expect(gitee('Merge Request Hook', { action: 'merge', pull_request: { number: 2, title: '修' } })).toEqual(['demo/shop 合并了 #2：修']);
  expect(gitee('Push Hook', { ref: 'refs/heads/master', total_commits_count: 30, commits: [{ message: 'a' }] })).toEqual(['demo/shop 的 master 有 30 次新提交']);
  expect(gitee('Note Hook', { action: 'comment' })).toBeNull();
});

const JINSHUJU = {
  form: 'ABC123',
  form_name: '周末班报名',
  entry: {
    serial_number: 59,
    field_1: '小明',
    field_2: '13812345678',
    field_4: ['画画', '书法'],
    field_10: ['https://files.test/a.png', 'https://files.test/b.png'],
    field_15: [{ name: '教材', number: 2 }, { name: '画笔', number: 1 }],
    field_21: { province: '陕西省', city: '西安市', district: '雁塔区', street: '高新路 1 号' },
    field_5: '',
    created_at: '2027-01-01T02:59:42.539Z',
    info_remote_ip: '1.2.3.4',
  },
};

it('表单：一题一项，照选好的发', () => {
  const fields = readFields(JINSHUJU);
  const of = (key: string) => fields.find((x) => x.key === key)?.value;
  expect(of('field_4')).toBe('画画、书法');
  expect(of('field_15')).toBe('教材 2；画笔 1');
  expect(of('field_21')).toBe('陕西省 西安市 雁塔区 高新路 1 号');
  const pick = (...keys: [string, string, boolean?][]) => pickItems(fields, keys.map(([key, label, personal]) => ({ key, label, personal })), true);
  expect(pick(['field_1', '姓名'], ['field_2', '电话', true], ['field_5', '备注'], ['field_10', '照片'])).toEqual([{ title: '姓名：小明', lines: [{ label: '电话', value: '13812345678', personal: true }, { label: '备注', value: '没填', blank: true }, { label: '照片', value: '（文件或网址，到原来的地方看）' }] }]);
  // 没填的也留着；换上的提示不再遮
  expect(pick(['field_5', '备注', true], ['field_10', '照片', true], ['field_99', '没有'], ['field_5', ''])).toEqual([{ title: '新的一份', lines: [{ label: '备注', value: '没填', blank: true }, { label: '照片', value: '（文件或网址，到原来的地方看）' }, { label: '没有', value: '没收到这一项', blank: true }] }]);
  // 第一项是个人信息时不能当标题，标题不会整个遮住
  expect(pick(['field_2', '电话', true])).toEqual([{ title: '新的一份', lines: [{ label: '电话', value: '13812345678', personal: true }] }]);
  expect(pick(['field_5', '备注'])).toEqual([{ title: '选好的几项都没有填' }]);
  expect(pick(['field_99', '没有'])).toBeNull();
  // 别的格式按层摊开；钥匙不给选，也不存
  expect(readFields({ 姓名: '小红', a: { b: [1, 2], accessToken: 'x' }, password: 'y', rows: [{ token: 'z', n: 1 }] })).toEqual([{ key: '姓名', value: '小红' }, { key: 'a.b', value: '1、2' }, { key: 'rows', value: '1' }]);
});

it('存下来的一定读得出来，不管多大多怪', () => {
  const big = Object.fromEntries(Array.from({ length: 500 }, (_, i) => [`第${i}项`, '很长'.repeat(1000)]));
  const raw = rawOf(false, readFields(big));
  expect(Buffer.byteLength(raw)).toBeLessThan(16 * 1024);
  expect(readRaw(raw)!.fields.length).toBeGreaterThan(10);
  const deep = JSON.parse(`${'{"a":'.repeat(3000)}1${'}'.repeat(3000)}`);
  expect(() => readFields(deep)).not.toThrow();
  expect(() => readKnown(deep, true)).not.toThrow();
  const started = performance.now();
  pickItems([{ key: 'a', value: 'http://'.repeat(70) + ' x' }], [{ key: 'a', label: '' }], true);
  readKnown({ text: '<at '.repeat(60_000) }, true);
  readKnown({ text: '<https://'.repeat(25_000) }, true);
  expect(performance.now() - started).toBeLessThan(500);
});

it('认得 Uptime Kuma 和几家机器人的格式', () => {
  const said = (body: unknown) => {
    const x = readKnown(body, true);
    return x && [x.title, ...(x.lines ?? []).map((l) => l.value), ...(x.url ? [x.url] : [])];
  };
  expect(said({ heartbeat: { status: 0, msg: 'timeout' }, monitor: { name: '官网' }, msg: '[官网] Down' })).toEqual(['官网 打不开了', 'timeout']);
  expect(said({ heartbeat: null, monitor: null, msg: 'Testing' })).toEqual(['Testing']);
  expect(said({ msg_type: 'text', content: { text: '第一行\n第二行' } })).toEqual(['第一行', '第二行']);
  expect(said({ msg_type: 'post', content: { post: { zh_cn: { title: '标题', content: [[{ tag: 'text', text: '你好' }, { tag: 'a', text: '链接', href: 'x' }]] } } } })).toEqual(['标题', '你好链接']);
  expect(said({ msg_type: 'interactive', card: { header: { title: { content: '报警' } }, elements: [{ tag: 'div', text: { content: '**CPU** 高' } }] } })).toEqual(['报警', 'CPU 高']);
  expect(said({ msgtype: 'markdown', markdown: { title: '构建', text: '### 构建失败\n> 分支 <font color="red">main</font>' } })).toEqual(['构建', '构建失败', '分支 main']);
  expect(said({ msgtype: 'text', text: { content: '你好' } })).toEqual(['你好']);
  expect(said({ msgtype: 'news', news: { articles: [{ title: '文章', description: '简介', url: 'https://a.test' }] } })).toEqual(['文章', '简介', 'https://a.test']);
  expect(said({ text: '概括', blocks: [{ type: 'section', text: { text: '正文 <https://a.test|看这里>' } }] })).toEqual(['正文 看这里']);
  expect(said({ title: '备份完成', text: '用了 3 分钟', url: 'https://a.test' })).toEqual(['备份完成', '用了 3 分钟', 'https://a.test']);
  for (const x of [{ 姓名: '小明' }, { msgtype: 'image', image: {} }, [], 5, {}]) expect(said(x)).toBeNull();
});

it('收 JSON、表单编码和纯文字；超过大小边读边停', async () => {
  const parse = (text: string, type = 'application/json') => parseBody(Buffer.from(text), type);
  expect(await parse('{"a":1}')).toEqual({ a: 1 });
  expect(await parse('{"a":1}', 'text/plain')).toEqual({ a: 1 });
  // 飞书多维表格里插入的字段带换行
  expect(await parse('{"备注":"第一行\n第二行\\"引号\\""}')).toEqual({ 备注: '第一行\n第二行"引号"' });
  expect(await parse('{"a":"坏"了"}')).toBeUndefined();
  expect(await parse('payload=%7B%22zen%22%3A%22x%22%7D', 'application/x-www-form-urlencoded')).toEqual({ zen: 'x' });
  expect(await parse('name=%E5%B0%8F%E6%98%8E&age=3', 'application/x-www-form-urlencoded')).toEqual({ name: '小明', age: '3' });
  expect(await parse('备份好了', 'application/x-www-form-urlencoded')).toBe('备份好了');
  expect(await parse('备份好了', 'text/plain')).toBe('备份好了');
  expect(await parse('')).toBeUndefined();
  const form = new FormData();
  form.append('data', '{"msg":"x"}');
  const sent = new Request('http://t', { method: 'POST', body: form });
  expect(await parseBody((await readBody(sent))!, sent.headers.get('content-type')!)).toEqual({ msg: 'x' });

  let pulled = 0;
  const body = new ReadableStream({ pull: (c) => (pulled++ < 1000 ? c.enqueue(new Uint8Array(64 * 1024)) : c.close()) });
  expect(await readBody(new Request('http://t', { method: 'POST', body, duplex: 'half' } as RequestInit))).toBeNull();
  expect(pulled).toBeLessThan(10);
});

it('每一种都有例子', () => {
  for (const app of HOOK_APPS) for (const zh of [true, false]) expect(hookSample({ ...HOOK_DEFAULTS, app }, zh)[0].title).toBeTruthy();
  expect(hookSample({ ...HOOK_DEFAULTS, app: 'jinshuju', fields: [{ key: 'field_1', label: '姓名' }] }, true)).toEqual([{ title: '姓名：（填的内容）' }]);
});
