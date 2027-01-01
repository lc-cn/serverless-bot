import type { NextResponse } from 'next/server';
import { checkGraph, checkReceiving } from '@/lib/canvas/access';
import type { Graph, NodeData } from '@/lib/canvas/graph';
import { deleteCanvas, insertCanvas, listBotCanvases, newCanvas } from '@/lib/canvas/store';
import { addPhrases, listPhrases, MAX_PHRASES } from '@/lib/customers/phrases';
import { apiMessage } from '@/lib/i18n/api-message';
import { hasPermission, storage } from '@/lib/persistence';
import { createWithinLimit } from '@/lib/security/resource-limits';
import type { BotConfig } from '@/types';
import {
  autoReplyName,
  buildRecords,
  deleteAutoReply,
  findAutoReply,
  findCatchAllFlows,
  listAutoReplies,
  pickPriority,
  type AutoReply,
} from './auto-reply';
import { type BotSettings, DEFAULT_TIMEZONE, getBotSettings, updateBotSettings } from './bot-settings';
import { CARD_DEFAULTS, CARDS, hasCard, type Card, type GroupSettings } from '@/lib/groups/cards';
import { getGroupSettings, saveGroupSettings } from '@/lib/groups/settings';
import { hasExtras } from './reply-extras';
import { readReplyImage, saveReplyImage } from './reply-images';
import { listReplyModels } from './reply-options';
import { saveRecords, undoAll } from './save-reply';
import { listSources, shareDocuments } from './shared-documents';

/** 把一个机器人上设好的带到另一个，两个都是同一个主人的。资料是一起用，其余各存一份，以后分别改 */

export const COPY_PARTS = ['usual', 'documents', 'cases', 'phrases', 'settings', 'groups'] as const;
export type CopyPart = (typeof COPY_PARTS)[number];

type User = { id: string; permissions?: string[] };
type Simple = Exclude<AutoReply, { kind: 'advanced' }>;

/** 要主人看一眼的：people 要重新选人；unfit 这个平台做不到或没填好；advanced 结构复杂没有带过来；image 图片没带过来；usual 平时的回答没换成；named 这边有同名但不一样的流程；failed 没有存上 */
export type CopyNote = { name: string; why: 'people' | 'unfit' | 'advanced' | 'image' | 'failed' | 'usual' | 'named' };
export type CopyResult = {
  /** 每一样带过来几项 */
  copied: Partial<Record<CopyPart, number>>;
  /** 原来就有一样的，没有再加 */
  same: number;
  notes: CopyNote[];
  /** 数量到上限了，后面的没有带 */
  limit: string | null;
};
export type CopyPreview = {
  /** 来源那边有几项，0 表示没有可以带的 */
  counts: Record<CopyPart, number>;
  /** 这边已经设过，带过来会换掉 */
  replaces: { usual: boolean; settings: boolean; groups: boolean };
};

const isUsual = (r: AutoReply): r is Simple => r.kind !== 'advanced' && r.words.length === 0 && r.where === 'all';
const isCase = (r: AutoReply): r is Simple => r.kind !== 'advanced' && !isUsual(r);
/** 结构复杂，但只用在来源那个机器人上的，带不过来要说一声；两边都在用的不用带 */
const isLeft = (r: AutoReply) => r.kind === 'advanced' && r.own && !r.elsewhere;
const caseKey = (r: Pick<Simple, 'words' | 'where'>) => JSON.stringify([r.words.map((w) => w.toLowerCase()).toSorted(), r.where]);

const SETTINGS = ['timezone', 'failureReply', 'aiDailyLimit', 'aiLimitReply', 'hours'] as const;

const greets = (s: BotSettings) => Boolean(s.welcome || hasExtras(s.welcomeExtras));

/** 这边自己设过的会被换成不一样的。时区和出错时的回复每个新机器人都有默认的，没动过不算 */
function replacesSettings(theirs: BotSettings, ours: BotSettings, defaultFailure: string): boolean {
  const differs = (a: unknown, b: unknown) => JSON.stringify(a) !== JSON.stringify(b);
  const isSet: Record<(typeof SETTINGS)[number], boolean> = {
    timezone: ours.timezone !== DEFAULT_TIMEZONE || Boolean(ours.hours),
    failureReply: Boolean(ours.failureReply) && ours.failureReply !== defaultFailure,
    aiDailyLimit: Boolean(ours.aiDailyLimit),
    aiLimitReply: Boolean(ours.aiLimitReply),
    hours: Boolean(ours.hours),
  };
  return (
    SETTINGS.some((key) => isSet[key] && theirs[key] && differs(ours[key], theirs[key])) ||
    (greets(ours) && greets(theirs) && differs([ours.welcome, ours.welcomeExtras], [theirs.welcome, theirs.welcomeExtras]))
  );
}

/** 一张卡片里能带走的：开没开着要在这边重新打开；频道的编号另一个机器人用不了；通知的地方别人也看得到时，主人要在这边自己确认 */
function groupRules<C extends Card>(settings: GroupSettings, card: C): Partial<GroupSettings[C]> {
  const { enabled: _enabled, channels: _channels, seenOk: _seenOk, ...rules } = settings[card] as GroupSettings[C] & { channels?: string[]; seenOk?: string };
  return rules as Partial<GroupSettings[C]>;
}
const sameRules = (a: GroupSettings, b: GroupSettings, card: Card) => JSON.stringify(groupRules(a, card)) === JSON.stringify(groupRules(b, card));
/** 那边开着或设过的卡片，并且这边的平台也有 */
const groupCards = (theirs: GroupSettings, from: BotConfig, to: BotConfig) =>
  CARDS.filter((card) => hasCard(from.platform, card) && hasCard(to.platform, card) && (theirs[card].enabled || !sameRules(theirs, CARD_DEFAULTS, card)));

export async function previewCopy(from: BotConfig, to: BotConfig): Promise<CopyPreview> {
  const [replies, canvases, sources, phrases, theirs, ours, mine, defaultFailure, theirGroups, ourGroups] = await Promise.all([
    listAutoReplies(from),
    listBotCanvases(from.id),
    listSources(to),
    listPhrases(from.id),
    getBotSettings(from.id),
    getBotSettings(to.id),
    listAutoReplies(to),
    apiMessage('autoReply.defaultFailure'),
    getGroupSettings(from.id),
    getGroupSettings(to.id),
  ]);
  const cards = groupCards(theirGroups, from, to);
  return {
    counts: {
      usual: Number(replies.some((r) => isUsual(r) && r.enabled)),
      documents: sources.find((s) => s.id === from.id)?.documents ?? 0,
      cases: replies.filter((r) => isCase(r) || isLeft(r)).length + canvases.length,
      phrases: phrases.length,
      settings: 1,
      groups: cards.length,
    },
    replaces: {
      usual: mine.some((r) => isUsual(r) && r.enabled),
      settings: replacesSettings(theirs, ours, defaultFailure),
      groups: cards.some((card) => !sameRules(ourGroups, CARD_DEFAULTS, card) && !sameRules(ourGroups, theirGroups, card)),
    },
  };
}

/** 编号是各个平台、各个机器人自己的，另一个机器人发不到，要重新选 */
function withoutPeople(graph: Graph): { graph: Graph; removed: boolean; /** 去掉以后还能照常开着 */ harmless: boolean; /** 原来只对选中的人，现在对所有人 */ widened: boolean } {
  let removed = false;
  let widened = false;
  let harmless = true;
  const nobody = { type: 'private' as const, id: '', name: '' };
  const clear = (data: NodeData): NodeData => {
    let next = data;
    if ('to' in next && typeof next.to === 'object' && next.to.id.trim()) {
      removed = true;
      // 叫主人来的那步不填也行，照样列在“等你回复”里
      if (next.kind !== 'human') harmless = false;
      next = { ...next, to: nobody } as NodeData;
    }
    if ('people' in next && next.people?.length) {
      removed = true;
      harmless = false;
      widened = true;
      next = { ...next, people: [] };
    }
    return next;
  };
  return { graph: { ...graph, nodes: graph.nodes.map((n) => ({ ...n, data: clear(n.data) })) }, removed, harmless, widened };
}

/** 比较两个流程是不是一样。人和图片各个机器人不同，摆在哪里不影响，都不比 */
const shapeOf = (graph: Graph) => JSON.stringify(withoutPeople(graph).graph, (key, value) => (['image', 'x', 'y'].includes(key) ? undefined : value));

export async function copySetup(user: User, from: BotConfig, to: BotConfig, parts: CopyPart[]): Promise<CopyResult> {
  const result: CopyResult = { copied: {}, same: 0, notes: [], limit: null };
  const count = (part: CopyPart, n = 1) => (result.copied[part] = (result.copied[part] ?? 0) + n);
  const canUseAi = hasPermission(user.permissions ?? [], ['agents:manage']);
  const wants = (part: CopyPart) => parts.includes(part);

  /** 图片跟着机器人存，来源删掉时会一起删，所以要另存一份。存不下时返回 undefined */
  const images = new Map<string, string | undefined>();
  const copyImage = async (id: string): Promise<string | undefined> => {
    if (!images.has(id)) {
      const data = await readReplyImage(id).catch(() => null);
      const saved = data ? await saveReplyImage(to, data) : 'full';
      images.set(id, saved === 'full' ? undefined : saved);
    }
    return images.get(id);
  };
  const withImage = async <T extends { image?: string }>(extras: T, name: string): Promise<T> => {
    if (!extras.image) return extras;
    const image = await copyImage(extras.image);
    if (!image) result.notes.push({ name, why: 'image' });
    const { image: _old, ...rest } = extras;
    return (image ? { ...rest, image } : rest) as T;
  };
  /** 一项没带成不影响别的 */
  const attempt = async (name: string, work: () => Promise<NextResponse | null | void>): Promise<boolean> => {
    try {
      const limited = await work();
      if (!limited) return true;
      result.limit = String(((await limited.json()) as { error?: unknown }).error ?? '');
    } catch (e) {
      console.error('[copy-setup] failed', e);
      result.notes.push({ name, why: 'failed' });
    }
    return false;
  };

  /** 来源的编号对应到新的，先后顺序跟着带过来 */
  const ids = new Map<string, string>();
  const replies = wants('usual') || wants('cases') ? await listAutoReplies(from) : [];
  const agents = replies.some((r) => r.kind === 'ai') ? await storage.getLlmAgentsByOwner(user.id) : [];

  const copyReply = async (r: Simple, replaces?: string): Promise<NextResponse | null> => {
    const undo: (() => Promise<unknown>)[] = [];
    try {
      const name = await autoReplyName(to, r.words);
      let agentId: string | null = null;
      if (r.kind === 'ai') {
        const agent = agents.find((a) => a.id === r.agentId);
        if (!agent) throw new Error('agent not found');
        const saved = await storage.saveLlmAgent(user.id, {
          name,
          configuredModelId: agent.configuredModelId,
          presetSystemPrompt: agent.presetSystemPrompt,
          extraJson: agent.extraJson ?? null,
          skillIds: agent.skillIds,
          toolIds: agent.toolIds,
          mcpServerIds: agent.mcpServerIds,
        });
        agentId = saved.id;
        undo.push(() => storage.deleteLlmAgent(saved.id, user.id));
      }
      const extras = r.kind === 'text' ? await withImage(r.extras, r.words.join('、') || name) : undefined;
      // 只有一张图、图又没带过来时，没有内容可以发
      if (r.kind === 'text' && !r.texts.some(Boolean) && !hasExtras(extras)) return null;
      const flows = (await storage.listFlowsForUser(user.id, 'message')).filter((f) => f.id !== replaces);
      const records = buildRecords({
        bot: to,
        userId: user.id,
        name,
        words: r.words,
        where: r.where,
        texts: r.kind === 'text' ? r.texts : null,
        extras,
        agentId,
        priority: pickPriority(r, flows, await findCatchAllFlows(to, flows)),
        enabled: r.enabled,
      });
      const limited = await saveRecords(user, records, undo);
      if (limited) {
        await undoAll(undo);
        return limited;
      }
      ids.set(r.id, records.flow.id);
      return null;
    } catch (e) {
      await undoAll(undo);
      throw e;
    }
  };

  if (wants('usual')) {
    const source = replies.find((r): r is Simple => isUsual(r) && r.enabled);
    const name = await apiMessage('copySetup.usual');
    if (source?.kind === 'ai' && !canUseAi) result.notes.push({ name, why: 'usual' });
    else if (source) {
      const old = (await listAutoReplies(to)).filter((r): r is Simple => isUsual(r) && r.enabled);
      const others = (await findCatchAllFlows(to, await storage.listFlowsForUser(user.id, 'message'))).filter((c) => c.where === 'all' && !old.some((r) => r.id === c.flow.id));
      // 复杂的流程已经在回答所有消息，要主人自己决定用哪个
      if (others.length > 0) result.notes.push({ name, why: 'usual' });
      else if (await attempt(name, () => copyReply(source, old[0]?.id))) {
        // 没有内容可以存时，这边原来的留着
        if (!ids.has(source.id)) result.notes.push({ name, why: 'failed' });
        else count('usual');
        // 新的存好了才去掉原来的
        for (const { id } of ids.has(source.id) ? old : []) {
          const found = await findAutoReply(to, id);
          if (found?.parts) await attempt(name, () => deleteAutoReply(found.parts!, found.shared || !canUseAi));
        }
      }
    }
  }

  if (wants('documents') && (await listSources(to)).some((s) => s.id === from.id && s.documents > 0)) {
    await attempt(from.name, async () => {
      await shareDocuments(to.id, from.id, true);
      count('documents');
    });
  }

  if (wants('cases')) {
    const [canvases, before, mine] = await Promise.all([listBotCanvases(from.id), listAutoReplies(to), listBotCanvases(to.id)]);
    const isNew = !before.some((r) => !isUsual(r)) && mine.length === 0;
    const have = new Set(before.filter(isCase).map(caseKey));
    const shapes = Map.groupBy(mine, (c) => c.name);
    for (const r of replies) {
      const usual: boolean = isUsual(r);
      if (usual) continue;
      if (r.kind === 'advanced') {
        if (isLeft(r)) result.notes.push({ name: r.name, why: 'advanced' });
        continue;
      }
      if (result.limit) break;
      const name = r.words.join('、') || r.name;
      if (have.has(caseKey(r))) result.same++;
      else if (r.kind === 'ai' && !canUseAi) result.notes.push({ name, why: 'failed' });
      else if (await attempt(name, () => copyReply(r))) if (ids.has(r.id)) count('cases');
    }
    // 先加的在前，列表里的先后和来源一样
    for (const source of canvases.toReversed()) {
      if (result.limit) break;
      const named = shapes.get(source.name);
      if (named) {
        if (named.some((c) => shapeOf(c.graph) === shapeOf(source.graph))) result.same++;
        else result.notes.push({ name: source.name, why: 'named' });
        continue;
      }
      const { graph: bare, removed, harmless, widened } = withoutPeople(source.graph);
      const saved = await attempt(source.name, async () => {
        const nodes = [];
        for (const n of bare.nodes) nodes.push(n.data.kind === 'reply' && n.data.extras ? { ...n, data: { ...n.data, extras: await withImage(n.data.extras, source.name) } } : n);
        const graph: Graph = { ...bare, nodes };
        const uses = graph.nodes.some((n) => n.data.kind === 'ai');
        if (uses && !canUseAi) throw new Error('no permission to use AI');
        const fits = (await checkGraph(graph, to.platform, user.id, true)) === null;
        const enabled = source.enabled && harmless && fits && (await checkReceiving(to, graph)) === null;
        // 原来就关着的，没填好也不用提醒；但去掉了“只对这些人”要说，不然以后打开会对所有人
        if (widened || (source.enabled && (removed || !enabled))) result.notes.push({ name: source.name, why: harmless && !fits ? 'unfit' : removed ? 'people' : 'unfit' });
        const canvas = newCanvas({ botId: to.id, ownerId: user.id, name: source.name, enabled, graph });
        const limited = await createWithinLimit({ user, resource: 'flows', save: () => insertCanvas(canvas), undo: () => deleteCanvas(canvas.id, user.id) });
        if (!limited) ids.set(source.id, canvas.id);
        return limited;
      });
      if (saved) count('cases');
    }
    const { replyOrder } = await getBotSettings(from.id);
    const order = replyOrder.flatMap((id) => ids.get(id) ?? []);
    if (isNew && order.length > 0) await attempt(to.name, async () => void (await updateBotSettings(to.id, (old) => ({ ...old, replyOrder: order }))));
  }

  if (wants('phrases')) {
    const [theirs, mine] = await Promise.all([listPhrases(from.id), listPhrases(to.id)]);
    const have = new Set(mine.map((p) => p.content));
    const added = theirs.filter((p) => !have.has(p.content));
    result.same += theirs.length - added.length;
    const room = Math.max(0, MAX_PHRASES - mine.length);
    if (added.length > room) result.limit ??= await apiMessage('phrase.full');
    const some = added.slice(0, room);
    if (some.length > 0) await attempt(from.name, async () => { if (await addPhrases(to.id, some)) count('phrases', some.length); });
  }

  if (wants('settings')) {
    await attempt(await apiMessage('copySetup.settings'), async () => {
      const theirs = await getBotSettings(from.id);
      // 来源没填的，不把这边写好的清掉
      const greeting = { welcome: theirs.welcome, welcomeExtras: await withImage(theirs.welcomeExtras, await apiMessage('copySetup.welcome')) };
      const welcome = greeting.welcome || hasExtras(greeting.welcomeExtras) ? greeting : {};
      const some = Object.fromEntries(SETTINGS.filter((key) => theirs[key]).map((key) => [key, theirs[key]]));
      await updateBotSettings(to.id, (old) => ({ ...old, ...some, ...welcome, notifyUrl: old.notifyUrl || theirs.notifyUrl }));
      count('settings');
    });
  }

  if (wants('groups')) {
    await attempt(await apiMessage('copySetup.groups'), async () => {
      // 只带所有群共用的一套；哪个群单独改过的、信任谁都跟着那边的群
      const [theirs, ours] = await Promise.all([getGroupSettings(from.id), getGroupSettings(to.id)]);
      const cards = groupCards(theirs, from, to);
      for (const card of cards) {
        if (sameRules(theirs, ours, card) && sameRules(theirs, CARD_DEFAULTS, card) === false) result.same++;
        else {
          await saveGroupSettings(to.id, '', card, groupRules(theirs, card));
          count('groups');
        }
      }
      // 带过来了就要看得到“群管理”。没说过做什么的机器人是拿来回答的
      if (cards.length) await updateBotSettings(to.id, (old) => (old.uses.includes('groups') ? null : { ...old, uses: [...(old.uses.length ? old.uses : (['answer'] as const)), 'groups'] }));
    });
  }
  return result;
}
