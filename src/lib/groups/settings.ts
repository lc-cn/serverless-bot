import { db } from '@/lib/data-layer';
import { noteMissing, tablesMissing } from './missing-tables';
import { dropState, listStates } from './summary-store';
import { CARD_DEFAULTS, CARD_FIELDS, CARDS, type Card, type GroupSettings } from './cards';

/** 所有群共用的那一套存在这个编号下 */
export const SHARED = '';

type Row = { community_id: string; json: string };
type Saved = { shared?: string; own: Map<string, string> };
/** 一行里存的东西：每张卡片只存改过的项 */
type Stored = Partial<Record<Card, Record<string, unknown>>>;

async function readAll(botId: string): Promise<Saved> {
  const rows = tablesMissing() ? [] : await db.query<Row>('SELECT community_id, json FROM community_settings WHERE bot_id = ?', [botId]).catch((e) => {
    // 读不到时按都没打开处理
    if (!noteMissing(e)) console.warn('[groups] settings unavailable', String(e).slice(0, 200));
    return [] as Row[];
  });
  return { shared: rows.find((r) => r.community_id === SHARED)?.json, own: new Map(rows.filter((r) => r.community_id !== SHARED).map((r) => [r.community_id, r.json])) };
}

const parse = (json: string): Stored | null => {
  try {
    const x = JSON.parse(json);
    return x && typeof x === 'object' && !Array.isArray(x) ? x : null;
  } catch {
    return null;
  }
};

/** 盖上一层改过的项；内容坏了返回 null */
function overlay<C extends Card>(card: C, base: GroupSettings[C], json: string | undefined): GroupSettings[C] | null {
  if (json === undefined) return base;
  const stored = parse(json);
  if (!stored) return null;
  const read = CARD_FIELDS[card].partial().safeParse(stored[card] ?? {});
  return read.success ? ({ ...base, ...read.data } as GroupSettings[C]) : null;
}

/** 共用的一套加上这个群单独改过的。哪一层坏了，那张卡片就当成关着，不能拿默认值去处罚人 */
export function resolveSettings(shared: string | undefined, own?: string): GroupSettings {
  const one = <C extends Card>(card: C): GroupSettings[C] => {
    const base = overlay(card, CARD_DEFAULTS[card], shared);
    return (base && overlay(card, base, own)) ?? { ...CARD_DEFAULTS[card], enabled: false };
  };
  return { cleanup: one('cleanup'), welcome: one('welcome'), summary: one('summary') };
}

export async function getGroupSettings(botId: string, communityId: string = SHARED): Promise<GroupSettings> {
  const { shared, own } = await readAll(botId);
  return resolveSettings(shared, own.get(communityId));
}

/** 共用的一套、每个单独改过的群实际用的，以及它们改了哪些项 */
export async function listGroupSettings(botId: string): Promise<{ shared: GroupSettings; own: { communityId: string; settings: GroupSettings; changed: Partial<Record<Card, string[]>> }[] }> {
  const { shared, own } = await readAll(botId);
  return {
    shared: resolveSettings(shared),
    own: [...own].map(([communityId, json]) => {
      const stored = parse(json) ?? {};
      return { communityId, settings: resolveSettings(shared, json), changed: Object.fromEntries(CARDS.flatMap((c) => (stored[c] ? [[c, Object.keys(stored[c]!)]] : []))) };
    }),
  };
}

/** 有没有哪个群打开了这张卡片；不写是哪张时，任何一张都算 */
export async function isAnyOn(botId: string, card?: Card): Promise<boolean> {
  const { shared, own } = await readAll(botId);
  const on = (s: GroupSettings) => (card ? [card] : CARDS).some((c) => s[c].enabled);
  return on(resolveSettings(shared)) || [...own.values()].some((json) => on(resolveSettings(shared, json)));
}

/**
 * 改一张卡片的几项。patch 为 null 时去掉这个群单独改过的，用回共用的。
 * 读和写之间被别的请求改过时按新的内容重来。值要先用 CARD_FIELDS 检查过。
 */
export async function saveGroupSettings(botId: string, communityId: string, card: Card, patch: Record<string, unknown> | null): Promise<void> {
  await writeSettings(botId, communityId, card, patch);
  if (card === 'summary') await forgetStopped(botId);
}

/** 关掉了总结的群、去掉了的频道，马上忘掉进度。等定时检查才忘的话，很快又打开时会把关着时说的也算进去 */
async function forgetStopped(botId: string): Promise<void> {
  const states = await listStates(botId);
  if (!states.size) return;
  const rows = await db.query<Row>('SELECT community_id, json FROM community_settings WHERE bot_id = ?', [botId]);
  const json = new Map(rows.map((r) => [r.community_id, r.json]));
  const discord = (await db.queryOne<{ platform: string }>('SELECT platform FROM bots WHERE id = ?', [botId]))?.platform === 'discord';
  for (const [id, { communityId }] of states) {
    const { enabled, channels } = resolveSettings(json.get(SHARED), json.get(communityId)).summary;
    if (!enabled || (discord && !channels.includes(id))) await dropState(botId, id);
  }
}

async function writeSettings(botId: string, communityId: string, card: Card, patch: Record<string, unknown> | null): Promise<void> {
  const where = [botId, communityId];
  const read = () => db.queryOne<{ json: string }>('SELECT json FROM community_settings WHERE bot_id = ? AND community_id = ?', where);
  for (let attempt = 0; attempt < 5; attempt++) {
    const row = await read();
    const stored = (row && parse(row.json)) || {};
    const next: Stored = { ...stored, [card]: { ...stored[card], ...patch } };
    if (patch === null) delete next[card];
    const json = JSON.stringify(next);
    if (row?.json === json || (!row && patch === null)) return;
    if (row && communityId !== SHARED && Object.keys(next).length === 0) {
      if ((await db.execute('DELETE FROM community_settings WHERE bot_id = ? AND community_id = ? AND json = ?', [...where, row.json])).changes > 0) return;
    } else if (row) {
      const { changes } = await db.execute('UPDATE community_settings SET json = ?, updated_at = ? WHERE bot_id = ? AND community_id = ? AND json = ?', [json, Date.now(), ...where, row.json]);
      if (changes > 0) return;
    } else {
      try {
        await db.execute('INSERT INTO community_settings (bot_id, community_id, json, updated_at) VALUES (?, ?, ?, ?)', [...where, json, Date.now()]);
        return;
      } catch (e) {
        // 别的请求刚好先存了一份：按那一份重来
        if (!(await read())) throw e;
      }
    }
  }
  throw new Error('group settings are being changed by other requests');
}
