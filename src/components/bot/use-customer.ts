'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import type { CustomerChange, CustomerProfile } from '@/lib/customers/profile';
import type { Phrase, PhraseInput } from '@/lib/customers/phrases';
import type { CanPush } from '@/lib/chat/kept-replies';
import type { FollowUpView } from '@/lib/follow-ups/store';
import { getJson } from '@/lib/http/get-json';
import { sendJson } from '@/lib/http/send-json';
import type { Plan } from './follow-ups';

export type CustomerInfo = {
  profile: CustomerProfile;
  knownTags: string[];
  visits: { at: number; text: string }[];
  /** null：数据库还没升级，暂时用不了 */
  followUps: FollowUpView[] | null;
};

/** 私聊里这个人的资料；群里没有。seen 变了（对方又说话了）就重新取 */
export function useCustomer(botId: string, peerId: string | null, seen: number, onRemark: () => void) {
  const t = useTranslations('Customer');
  const [info, setInfo] = useState<(CustomerInfo & { of: string }) | null>(null);
  const [failed, setFailed] = useState(false);

  /** 存过几次 */
  const saves = useRef(0);
  const load = useCallback(async () => {
    if (!peerId) return;
    const query = new URLSearchParams({ bot_id: botId, peer_id: peerId });
    const asked = saves.current;
    try {
      const data = await getJson<CustomerInfo>(`/api/chat/customer?${query}`, '');
      // 等的时候又存了别的，这份已经旧了
      if (asked !== saves.current) return;
      setInfo({ ...data, of: peerId });
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [botId, peerId]);
  useEffect(() => {
    void load();
  }, [load, seen]);

  const keep = (data: { profile: CustomerProfile } | null) => {
    if (data) setInfo((now) => (now?.of === peerId ? { ...now, profile: data.profile } : now));
    return data !== null;
  };
  // 一个一个存，后改的才不会被先改的盖掉
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  /** 正在关掉页面：排着队就来不及发了，全都马上发 */
  const leaving = useRef(false);
  const lined = useRef(new Set<() => Promise<boolean>>());
  useEffect(() => {
    const mark = (e: Event) => {
      leaving.current = e.type === 'pagehide';
      if (leaving.current) for (const start of [...lined.current]) void start();
    };
    window.addEventListener('pagehide', mark, true);
    window.addEventListener('pageshow', mark);
    return () => {
      window.removeEventListener('pagehide', mark, true);
      window.removeEventListener('pageshow', mark);
    };
  }, []);
  const save = (change: Partial<CustomerChange>): Promise<boolean> => {
    saves.current++;
    if (leaving.current) return saveNow(change);
    let sent: Promise<boolean> | undefined;
    const start = () => {
      lined.current.delete(start);
      return (sent ??= saveNow(change));
    };
    lined.current.add(start);
    const mine = queue.current.then(start);
    queue.current = mine;
    return mine;
  };
  const saveNow = async (change: Partial<CustomerChange>) => {
    const data = await sendJson<{ profile: CustomerProfile }>('/api/chat/customer', 'PATCH', { bot_id: botId, peer_id: peerId, ...change }, t('saveFailed'), { keepalive: true });
    saves.current++;
    if (data && change.remark !== undefined) onRemark();
    return keep(data);
  };
  const summarize = async () =>
    keep(await sendJson<{ profile: CustomerProfile }>('/api/chat/customer/summary', 'POST', { bot_id: botId, peer_id: peerId }, t('saveFailed')));

  const setFollowUps = async (method: 'POST' | 'DELETE', body: object) => {
    const data = await sendJson<{ followUps: FollowUpView[] }>('/api/chat/customer/follow-ups', method, { bot_id: botId, peer_id: peerId, ...body }, t('saveFailed'));
    saves.current++;
    if (data) setInfo((now) => (now?.of === peerId ? { ...now, followUps: data.followUps } : now));
    return data !== null;
  };

  return { info: info?.of === peerId ? info : null, failed, load, save, summarize, plan: (plan: Plan) => setFollowUps('POST', plan), unplan: (id: string) => setFollowUps('DELETE', { id }) };
}
export type Customer = ReturnType<typeof useCustomer>;

/** 这个机器人的话术，整个会话页共用一份 */
export function usePhrases(botId: string) {
  const t = useTranslations('Phrases');
  const [data, setData] = useState<{ phrases: Phrase[]; canAskAi: boolean; canPush: CanPush; canManage: boolean } | null>(null);
  const url = `/api/bots/${encodeURIComponent(botId)}/phrases`;
  const load = useCallback(async () => {
    setData(await getJson<{ phrases: Phrase[]; canAskAi: boolean; canPush: CanPush; canManage: boolean }>(url, '').catch(() => null));
  }, [url]);
  useEffect(() => {
    void load();
  }, [load]);

  const send = async (path: string, method: 'POST' | 'PUT' | 'DELETE', body: unknown) => {
    const done = await sendJson<{ phrases: Phrase[] }>(url + path, method, body, t('saveFailed'));
    if (done) setData((now) => ({ canAskAi: now?.canAskAi ?? false, canPush: now?.canPush ?? 'yes', canManage: now?.canManage ?? false, phrases: done.phrases }));
    return done !== null;
  };
  return {
    phrases: data?.phrases ?? null,
    canAskAi: data?.canAskAi ?? false,
    /** 同事只能用，不能改 */
    canManage: data?.canManage ?? false,
    /** no：这个公众号不能主动发消息，回复要等对方下次说话时送达；unknown：还没试过 */
    canPush: data?.canPush ?? 'yes',
    add: (phrases: PhraseInput[]) => send('', 'POST', { phrases }),
    update: (id: string, phrase: PhraseInput) => send(`/${id}`, 'PUT', phrase),
    remove: (id: string) => send(`/${id}`, 'DELETE', undefined),
  };
}
export type Phrases = ReturnType<typeof usePhrases>;
