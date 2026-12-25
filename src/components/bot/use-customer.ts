'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import type { CustomerChange, CustomerProfile } from '@/lib/customers/profile';
import type { Phrase, PhraseInput } from '@/lib/customers/phrases';
import { getJson } from '@/lib/http/get-json';
import { sendJson } from '@/lib/http/send-json';

export type CustomerInfo = { profile: CustomerProfile; knownTags: string[]; visits: { at: number; text: string }[] };

/** 私聊里这个人的资料；群里没有。seen 变了（对方又说话了）就重新取 */
export function useCustomer(botId: string, peerId: string | null, seen: number, onRemark: () => void) {
  const t = useTranslations('Customer');
  const [info, setInfo] = useState<(CustomerInfo & { of: string }) | null>(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    if (!peerId) return;
    const query = new URLSearchParams({ bot_id: botId, peer_id: peerId });
    try {
      const data = await getJson<CustomerInfo>(`/api/chat/customer?${query}`, '');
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
  const save = (change: Partial<CustomerChange>): Promise<boolean> => {
    const mine = queue.current.then(() => saveNow(change));
    queue.current = mine;
    return mine;
  };
  const saveNow = async (change: Partial<CustomerChange>) => {
    const data = await sendJson<{ profile: CustomerProfile }>('/api/chat/customer', 'PATCH', { bot_id: botId, peer_id: peerId, ...change }, t('saveFailed'), { keepalive: true });
    if (data && change.remark !== undefined) onRemark();
    return keep(data);
  };
  const summarize = async () =>
    keep(await sendJson<{ profile: CustomerProfile }>('/api/chat/customer/summary', 'POST', { bot_id: botId, peer_id: peerId }, t('saveFailed')));

  return { info: info?.of === peerId ? info : null, failed, load, save, summarize };
}
export type Customer = ReturnType<typeof useCustomer>;

/** 这个机器人的话术，整个会话页共用一份 */
export function usePhrases(botId: string) {
  const t = useTranslations('Phrases');
  const [data, setData] = useState<{ phrases: Phrase[]; canAskAi: boolean; cannotPush: boolean } | null>(null);
  const url = `/api/bots/${encodeURIComponent(botId)}/phrases`;
  const load = useCallback(async () => {
    setData(await getJson<{ phrases: Phrase[]; canAskAi: boolean; cannotPush: boolean }>(url, '').catch(() => null));
  }, [url]);
  useEffect(() => {
    void load();
  }, [load]);

  const send = async (path: string, method: 'POST' | 'PUT' | 'DELETE', body: unknown) => {
    const done = await sendJson<{ phrases: Phrase[] }>(url + path, method, body, t('saveFailed'));
    if (done) setData((now) => ({ canAskAi: now?.canAskAi ?? false, cannotPush: now?.cannotPush ?? false, phrases: done.phrases }));
    return done !== null;
  };
  return {
    phrases: data?.phrases ?? null,
    canAskAi: data?.canAskAi ?? false,
    /** 这个公众号不能主动发消息，回复要等对方下次说话时送达 */
    cannotPush: data?.cannotPush ?? false,
    add: (phrases: PhraseInput[]) => send('', 'POST', { phrases }),
    update: (id: string, phrase: PhraseInput) => send(`/${id}`, 'PUT', phrase),
    remove: (id: string) => send(`/${id}`, 'DELETE', undefined),
  };
}
export type Phrases = ReturnType<typeof usePhrases>;
