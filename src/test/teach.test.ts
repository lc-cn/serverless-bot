import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { lessonOf } from '@/components/bot/teach';
import type { Bot } from '@/core/bot';
import type { BotEvent } from '@/types';

/** 在会话里改正 AI 的回答：认得出哪条是 AI 答的，改正后存进资料，下次照着答 */

const dir = mkdtempSync(join(tmpdir(), 'serverless-bot-teach-'));
const state = vi.hoisted(() => ({ user: { id: 'owner', permissions: [] as string[] } }));
vi.mock('@/lib/auth/next-auth', () => ({ auth: async () => ({ user: state.user }) }));
vi.mock('@/lib/i18n/server-locale', () => ({ getServerApiLocale: async () => 'zh-CN' }));
vi.mock('@/i18n/server-redirect', () => ({ localizedRedirect: async () => undefined }));

let db: typeof import('@/lib/data-layer').db;
let knowledge: typeof import('@/lib/bots/knowledge');

beforeAll(async () => {
  vi.stubEnv('DATABASE_ENGINE', 'nodejs-sqlite');
  vi.stubEnv('SQLITE_PATH', join(dir, 'test.db'));
  vi.stubEnv('NEXTAUTH_SECRET', 'test-secret');
  vi.stubEnv('KV_BACKEND', 'memory');
  ({ db } = await import('@/lib/data-layer'));
  const { runSqliteMigrations } = await import('@/lib/database/sql-migrate');
  expect((await runSqliteMigrations(db)).errors).toEqual([]);
  knowledge = await import('@/lib/bots/knowledge');
  for (const id of ['owner', 'mate', 'stranger']) {
    await db.execute('INSERT INTO users (id, name, is_active, created_at, updated_at) VALUES (?, ?, 1, ?, ?)', [id, id, '2026-01-01', '2026-01-01']);
  }
  const { saveBot } = await import('@/lib/persistence/data');
  for (const [id, platform] of [['b1', 'telegram'], ['w1', 'web']]) {
    await saveBot({ id, platform, name: id, enabled: true, config: {}, ownerId: 'owner', createdAt: 1, updatedAt: 1 });
  }
  await (await import('@/lib/bots/members')).addMember('b1', 'mate');
});
beforeEach(async () => {
  state.user = { id: 'owner', permissions: ['bots:read', 'bots:update'] };
  await db.execute('DELETE FROM bot_documents');
  await db.execute('DELETE FROM bot_unanswered');
});
afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

const teach = async (question: string, answer: string) => {
  const { POST } = await import('@/app/api/bots/[bot_id]/answers/route');
  const request = new NextRequest('http://test.local/api', { method: 'POST', body: JSON.stringify({ question, answer }) });
  return (await POST(request, { params: Promise.resolve({ bot_id: 'b1' }) })).status;
};
const contents = async () => Promise.all((await knowledge.listDocuments('b1')).map(async (d) => (await knowledge.getDocument('b1', d.id))!.content));

it('存进同一份资料；同一个问题再改就换成新的，别的不动', async () => {
  const { recordUnanswered, listUnanswered } = await import('@/lib/bots/unanswered');
  await recordUnanswered('b1', '几点关门');
  expect(await teach('几点关门？', '九点\n\n周末十点')).toBe(200);
  expect(await listUnanswered('b1')).toEqual([]);
  expect(await teach('能停车吗', '能')).toBe(200);
  expect(await teach('几点关门', '八点')).toBe(200);
  expect(await contents()).toEqual(['问：能停车吗\n答：能\n\n问：几点关门\n答：八点']);
  const [{ chars }] = await knowledge.listDocuments('b1');
  expect(chars).toBe((await contents())[0].length);
  // 两个人同时改同一条，也只留一条
  await Promise.all(['七点', '六点'].map((x) => teach('几点关门', x)));
  expect((await contents())[0].match(/几点关门/g)).toHaveLength(1);
  // 问题写成几行也还是一条
  expect(await teach('你好\n能停车吗', '能，免费')).toBe(200);
  expect((await contents())[0]).toContain('问：你好 能停车吗\n答：能，免费');
});

it('告诉模型以改正过的为准；没改正过就不提', async () => {
  await knowledge.saveDocument('b1', { name: '营业时间', content: '九点关门' });
  const prompt = () => knowledge.knowledgePrompt(knowledge.readDocuments('b1'), '几点关门');
  expect(await prompt()).not.toContain('改正');
  await teach('几点关门', '八点');
  expect(await prompt()).toContain('“补充问答”是主人看过回答以后补充和改正的');
});

it('两种语言里资料的名称和认的一致', async () => {
  const names = await Promise.all(['zh-CN', 'en'].map(async (l) => (await import(`@/messages/${l}.json`)).default.Api.knowledge.answersName));
  expect(names).toEqual(knowledge.ANSWERS_NAMES);
});

it('同事和外人不能教', async () => {
  for (const id of ['mate', 'stranger']) {
    state.user = { id, permissions: ['bots:read', 'bots:update'] };
    expect(await teach('a', 'b')).toBeGreaterThanOrEqual(403);
  }
  expect(await contents()).toEqual([]);
});

it('记录里分得出 AI 答的和写好的内容，网页聊天也一样', async () => {
  const { withHistory } = await import('@/lib/chat/record-history');
  const { saveWebReply } = await import('@/lib/webchat/messages');
  const { getChatStore } = await import('@/lib/persistence');
  const text = (x: string) => [{ type: 'text' as const, data: { text: x } }];
  for (const [platform, id] of [['telegram', 'b1'], ['web', 'w1']]) {
    const reply = platform === 'web' ? (_: unknown, m: never) => saveWebReply(id, '9', m, 'bot') : async () => ({ success: true });
    const answers = new Set<string>();
    const bot = withHistory({ id, platform, reply } as unknown as Bot, answers);
    const event = { type: 'message', subType: 'private', platform, botId: id, sender: { userId: '9' } } as unknown as BotEvent;
    await bot.reply(event, text('写好的欢迎语'));
    answers.add('九点关门');
    await bot.reply(event, text('您好，九点关门。'));
    await bot.reply(event, text('写好的结束语'));
    const rows = (await getChatStore().listMessages({ platform, botId: id, peerType: 'contact', peerId: '9' })).toReversed();
    expect(Object.fromEntries(rows.map((m) => [m.text, m.id.split('-')[0]]))).toEqual({ 写好的欢迎语: 'bot', '您好，九点关门。': 'ai', 写好的结束语: 'bot' });
  }
});

it('找到对方问的那句；写好的内容、群发和没人问的不提供', () => {
  const m = (id: string, role: 'user' | 'bot', text: string) => ({ id, role, text });
  const list = [m('ai-0', 'bot', '欢迎'), m('1', 'user', '你好'), m('2', 'user', '几点关门'), m('bot-1', 'bot', '稍等'), m('ai-1', 'bot', '九点'), m('me-1', 'bot', '八点')];
  expect(lessonOf(list, 0)).toBeNull();
  expect(lessonOf(list, 3)).toBeNull();
  expect(lessonOf(list, 4)).toEqual({ kind: 'fix', question: '你好 几点关门', answer: '九点' });
  expect(lessonOf(list, 5)).toEqual({ kind: 'keep', question: '你好 几点关门', answer: '八点' });
  expect(lessonOf([list[1], { ...m('me-2', 'bot', '通知'), broadcast: true }], 1)).toBeNull();
});

it('改正时不动主人自己加的内容，只差符号的问题不算同一个', async () => {
  await teach('几点关门', '九点\n\n问：这也是答案');
  const [{ id }] = await knowledge.listDocuments('b1');
  const doc = (await knowledge.getDocument('b1', id))!;
  await knowledge.saveDocument('b1', { name: doc.name, content: `${doc.content}\n\n## 售后\n七天可退` }, doc);
  await teach('几点关门？', '八点');
  expect(await contents()).toEqual(['## 售后\n七天可退\n\n问：几点关门？\n答：八点']);
  await teach('C++ 课多少钱', '100');
  await teach('C# 课多少钱', '200');
  await teach('c++课多少钱？', '300');
  expect((await contents())[0]).toContain('答：200\n\n问：c++课多少钱？\n答：300');
  expect((await contents())[0]).not.toContain('答：100');
  await teach('「C#」课多少钱😊', '400');
  expect((await contents())[0]).not.toContain('答：200');
  // 手动写的、别处粘贴来的，没有空行或换行符不同也分得开
  const now = (await knowledge.getDocument('b1', id))!;
  await knowledge.saveDocument('b1', { name: doc.name, content: '问：甲\r\n答：1\r\n问：乙\r\n答：2\r\n \r\n备注' }, now);
  await teach('甲', '3');
  expect(await contents()).toEqual(['问：乙\n答：2\n\n备注\n\n问：甲\n答：3']);
});

it('一起用的资料里有同一个问题时，用自己改正的', async () => {
  const { updateBotSettings } = await import('@/lib/bots/bot-settings');
  await knowledge.saveDocument('w1', { name: 'Added answers', content: '问：几点关门\n答：十点\n\n问：能停车吗\n答：能' });
  await updateBotSettings('b1', (old) => ({ ...old, sharedDocs: ['w1'] }));
  await teach('几点关门', '八点');
  const prompt = await knowledge.knowledgePrompt(knowledge.readDocuments('b1'), '几点关门');
  await updateBotSettings('b1', (old) => ({ ...old, sharedDocs: [] }));
  expect(prompt).not.toContain('十点');
  expect(prompt).toContain('能停车吗');
  expect(prompt).toContain('“补充问答”和“Added answers”');
});
