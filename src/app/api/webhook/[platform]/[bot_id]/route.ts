import { errorForLog, eventIdForLog } from '@/lib/shared/log-privacy';
import { inBackground } from '@/lib/shared/in-background';
import { randomUUID } from 'node:crypto';
import { after, NextRequest, NextResponse } from 'next/server';
import { adapterRegistry, type WebhookResponse } from '@/core';
import { processWechatMpWebhook } from '@/adapters/wechat-mp/inbound';
import { storage } from '@/lib/persistence';
import { getOrCreateTraceId } from '@/lib/runtime/request-trace';
import { QQAdapter } from '@/adapters/qq';
import {
  cacheWebhookChatDirectory,
  lookUpSender,
  runWebhookFlowPipeline,
} from '@/lib/webhook/process-webhook-flows';
import {
  claimWebhookEvent,
  enqueueWebhookFlowJob,
  isWebhookEventProcessed,
  releaseWebhookEvent,
  settleWebhookEvent,
} from '@/lib/webhook/webhook-flow-queue';
import { whoseMessage } from '@/lib/assistant/who';
import { noteCommunity } from '@/lib/groups/communities';
import { keepDbConnected } from '@/lib/database/keep-connected';
import { markWebhookSeen } from '@/lib/bots/webhook-seen';
import { isWebhookFlowAsync, isWebhookFlowDedupeOnSuccessOnly } from '@/lib/webhook/webhook-env';
import { MAX_PASSIVE_BYTES, wechatMpPassiveReplyStorage } from '@/lib/runtime/wechat-mp-passive-context';
import { askToFetch, fetchLate, saveLate, takeLate } from '@/lib/runtime/wechat-mp-late';
import { getBotSettings, getChatPausedUntil } from '@/lib/bots/bot-settings';
import { putBackReplies, takeKeptReplies, type KeptReply } from '@/lib/chat/kept-replies';
import { utf8Bytes } from '@/lib/shared/split-text';
import { holdFirst, joinHeld, type Delivery } from '@/lib/webhook/wechat-mp-hold';
import { kvRestNetworkFailureHint } from '@/lib/kv/kv-error-hint';

// 确保适配器被注册
import '@/adapters';
import { isBotOn } from '@/lib/bots/is-bot-on';

/** 公众号里对方用来取剩下内容的话 */
const ASKS_FOR_REST = /^(1|继续|好|好的|嗯|ok|[?？])$/i;

/** 主人接手了这个会话，或整个机器人都停了自动回复 */
async function isAnsweredByPerson(botId: string, openid: string): Promise<boolean> {
  const [until, settings] = await Promise.all([
    getChatPausedUntil(botId, { peerType: 'contact', peerId: openid }).catch(() => null),
    getBotSettings(botId).catch(() => null),
  ]);
  return until !== null || Boolean(settings?.paused);
}

export const maxDuration = 300;
/** AsyncLocalStorage（微信随响应回复）依赖 Node runtime */
export const runtime = 'nodejs';

function nextResponseFromWebhook(webhookResponse: WebhookResponse): NextResponse {
  // 204 不能带内容
  if (webhookResponse.body === null) return new NextResponse(null, { status: webhookResponse.status });
  if (typeof webhookResponse.body === 'string') {
    return new NextResponse(webhookResponse.body, {
      status: webhookResponse.status,
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
        ...webhookResponse.headers,
      },
    });
  }
  return new NextResponse(JSON.stringify(webhookResponse.body), {
    status: webhookResponse.status,
    headers: {
      'Content-Type': 'application/json',
      ...webhookResponse.headers,
    },
  });
}

interface RouteParams {
  params: Promise<{
    platform: string;
    bot_id: string;
  }>;
}

/**
 * Webhook 处理入口
 * 接收来自各平台的事件，交付到对应的 Adapter 处理
 */
export async function POST(request: NextRequest, { params }: RouteParams) {
  const resolvedParams = await params;
  const { platform, bot_id: botId } = resolvedParams;
  const traceId = getOrCreateTraceId(request.headers);
  const receivedAt = Date.now();

  try {
    console.info(`[trace:${traceId}] [Webhook] Incoming request`, { platform, botId });
    // 1. 获取 Adapter
    const adapter = adapterRegistry.get(platform);
    if (!adapter) {
      console.error(`[trace:${traceId}] [Webhook] Adapter not found`, { platform });
      return NextResponse.json(
        { error: 'Platform not supported' },
        { status: 404 }
      );
    }

    // 必须保留原始的 body 用于签名验证。要在查数据库之前读：平台等不及断开后就读不到了，这条消息会丢
    const bodyText = await request.text();

    // 2. 获取 Bot 配置
    const botConfig = await storage.getBot(botId);
    if (!botConfig) {
      console.error(`[trace:${traceId}] [Webhook] Bot not found`, { botId });
      return NextResponse.json(
        { error: 'Bot not found' },
        { status: 404 }
      );
    }

    if (botConfig.platform !== platform) {
      console.error(`[trace:${traceId}] [Webhook] Platform mismatch`, {
        path: platform,
        botPlatform: botConfig.platform,
        botId,
      });
      return NextResponse.json({ error: 'Platform mismatch' }, { status: 400 });
    }

    console.debug('[Webhook] Bot config loaded', { ms: Date.now() - receivedAt });

    const query: Record<string, string> = {};
    request.nextUrl.searchParams.forEach((value, key) => {
      query[key] = value;
    });

    // 3. 解析请求数据
    let rawData: any;
    if (platform === 'wechat_mp') {
      const w = processWechatMpWebhook(bodyText, botConfig.config || {}, query);
      if (!w.ok) {
        console.error('[Webhook] WeChat MP verify/decrypt failed', { botId });
        return NextResponse.json({ error: 'Verification failed' }, { status: 401 });
      }
      rawData = w.fields;
    } else {
      try {
        rawData = bodyText ? JSON.parse(bodyText) : null;
      } catch (e) {
        console.error('[Webhook] Failed to parse body as JSON', errorForLog(e));
        return NextResponse.json(
          { error: 'Invalid JSON' },
          { status: 400 }
        );
      }
    }

    const headers: Record<string, string> = {};
    request.headers.forEach((value, key) => {
      headers[key] = value;
    });
    console.debug('[Webhook] Headers snapshot', Object.keys(headers));

    // 4. 验证 Webhook（微信已在上方完成验签 + 解密）
    console.debug('[Webhook] Bot config keys:', Object.keys(botConfig.config || {}));
    if (platform !== 'wechat_mp') {
      const isValid = await adapter.verifyWebhook(
        bodyText,
        headers,
        botConfig.config || {},
        query
      );

      if (!isValid) {
        console.error('[Webhook] Verification failed', { botId });
        return NextResponse.json(
          { error: 'Verification failed' },
          { status: 401 }
        );
      }
    }
    console.info(`[trace:${traceId}] [Webhook] Verification passed`);
    keepDbConnected();
    const parts = adapter.splitWebhook?.(rawData);
    // 空的推送只是检查地址，那边的开关不一定开了，等真的收到消息才算接通
    if (parts?.length !== 0) await markWebhookSeen(botId);
    const webhookAsync = await isWebhookFlowAsync();

    const continueWebhook = async (rawData: any): Promise<NextResponse> => {
    // 5. 特殊处理 QQ 回调地址验证（op=13）
    if (platform === 'qq' && rawData?.op === 13) {
      const data = rawData.d;
      const plainToken = data?.plain_token;
      const eventTs = data?.event_ts;
      const appSecret = botConfig.config?.appSecret as string;

      if (appSecret && plainToken && eventTs) {
        const validationResponse = QQAdapter.generateValidationResponse(appSecret, plainToken, eventTs);
        return NextResponse.json(validationResponse);
      }
    }

    // 6. 解析事件
    const event = await adapter.parseEvent(botId, rawData as any, headers);

    if (!event) {
      console.warn('[Webhook] Event parse returned null', { botId });
      // 返回成功响应，因为可能是不需要处理的事件类型
      // 对于 Discord，需要返回特定的 PING 响应格式
      const webhookResponse = adapter.getWebhookResponse(rawData as any);
      return nextResponseFromWebhook(webhookResponse);
    }
    // 停用时仍要通过上面的地址核对，但不处理消息
    if (!isBotOn(botConfig)) {
      console.info('[Webhook] Bot disabled', { botId });
      // 被移出群、群换了编号要记下，群里的数据才会按时删掉
      if (event.type === 'notice' && (event.ownStatus === 'removed' || typeof event.ownStatus === 'object')) await noteCommunity(adapter.getOrCreateBot(botConfig), event);
      // Discord 的正常响应表示“稍后回复”，会让对方一直等
      return platform === 'discord' && rawData?.token
        ? NextResponse.json({ error: 'Bot is disabled' }, { status: 403 })
        : nextResponseFromWebhook(adapter.getWebhookResponse(rawData as any));
    }
    console.info('[Webhook] Event parsed', { type: event.type, subType: event.subType });

    const dedupeAfterSuccess = await isWebhookFlowDedupeOnSuccessOnly();
    // 微信重发的请求接着等上一次的答案，不重新处理
    const inbound = wechatMpPassiveReplyStorage.getStore();
    const delivery: Delivery | null =
      platform === 'wechat_mp' && inbound?.open && event.sender
        ? {
            key: `${botId}:${event.id}`,
            botId,
            openid: event.sender.userId,
            receivedAt,
            ackWithinMs: adapter.ackWithinMs ?? 4500,
            respond: (store) =>
              wechatMpPassiveReplyStorage.run(store, () => nextResponseFromWebhook(adapter.getWebhookResponse())),
          }
        : null;
    const joined = delivery && joinHeld(delivery);
    if (joined) return (await joined) as NextResponse;

    // 7. 去重：平台在超时或网络抖动后会重发同一事件
    let claimed = false;
    try {
      let state: 'claimed' | 'running' | 'duplicate';
      if (dedupeAfterSuccess) {
        state = (await isWebhookEventProcessed(platform, botId, event.id)) ? 'duplicate' : 'claimed';
      } else {
        state = await claimWebhookEvent(platform, botId, event.id, randomUUID());
        claimed = state === 'claimed';
      }
      // 另一次投递还在处理：返回 503 让平台稍后再发，避免它中途失败后消息丢失。
      // 微信例外：收到非 success 响应会向用户提示「服务故障」。
      if (state === 'running' && platform !== 'wechat_mp') {
        console.info(`[trace:${traceId}] [Webhook] Event still processing`, { eventId: eventIdForLog(event) });
        return NextResponse.json(
          { error: 'Event is still being processed' },
          { status: 503, headers: { 'Retry-After': '10' } },
        );
      }
      if (state !== 'claimed') {
        // 查重期间，上一次投递可能刚开始处理
        const late = delivery && joinHeld(delivery);
        if (late) return (await late) as NextResponse;
        console.info(`[trace:${traceId}] [Webhook] Duplicate event skipped`, { eventId: eventIdForLog(event) });
        return nextResponseFromWebhook(adapter.getWebhookResponse(rawData as any));
      }
    } catch (dedupeErr) {
      // KV 不可用时宁可重复处理，也不丢消息
      console.warn(
        `[trace:${traceId}] [Webhook] dedupe check failed${kvRestNetworkFailureHint(dedupeErr)}`,
        dedupeErr,
      );
    }

    const processEvent = async (onAnswered?: () => void): Promise<void> => {
    let rest: string | null = null;
    let kept: KeptReply[] = [];
    try {
    // 8. 获取或创建 Bot 实例
    const bot = adapter.getOrCreateBot(botConfig);
    console.debug('[Webhook] Bot instance ready', { platform: bot.platform, botId: bot.id });

    await bot.completeEvent(event).catch((e) => console.warn('[Webhook] complete event failed', errorForLog(e)));
    // 主人对私人助手说的话：不进联系人，也不写进队列
    const mine = await whoseMessage(bot, event);

    // 记下机器人在哪些群里；事件里的群名要上一步补好才有
    const community = noteCommunity(bot, event);

    // 9. 预处理：缓存联系人/群组，便于聊天面板读取
    // 回复用不到，不等它写完
    const directory = mine ? undefined : cacheWebhookChatDirectory({ platform, botId, event }).then(
      () => inBackground(lookUpSender(bot, event)),
      (cacheErr) =>
        console.warn(
          `[Webhook] cache contacts/groups failed${kvRestNetworkFailureHint(cacheErr)}`,
          cacheErr,
        ),
    );

    // 公众号上次没来得及发完的内容，趁这次响应送达
    let gotRest = false;
    if (delivery && event.type === 'message') {
      const asksForRest = ASKS_FOR_REST.test(event.rawContent.trim());
      let expected = false;
      if (asksForRest) ({ expected, text: rest } = await fetchLate(botId, delivery.openid, delivery.key));
      const taking = asksForRest ? Promise.resolve(rest) : takeLate(botId, delivery.openid);
      const keeping = takeKeptReplies(botId, delivery.openid, taking.then((text) => MAX_PASSIVE_BYTES - (text ? utf8Bytes(text) + 1 : 0)));
      rest = await taking;
      const { taken, more } = await keeping;
      kept = taken;
      // 由人来回的会话里，“好”“1”也是对主人说的，要照常记下来
      gotRest = asksForRest && expected && !(await isAnsweredByPerson(botId, delivery.openid));
      if (more && inbound) {
        inbound.hint = 'more';
        await askToFetch(botId, delivery.openid);
      }
      for (const text of [rest, ...kept.map((x) => x.text)]) {
        if (text) await bot.reply(event, [{ type: 'text', data: { text } }]);
      }
    }

    // 10. 处理事件（同步）或异步入队（平台设置 webhookFlowAsync）
    let results: Awaited<ReturnType<typeof runWebhookFlowPipeline>>;
    if (gotRest || (event.type === 'notice' && event.recordOnly)) {
      results = [];
    } else if (webhookAsync && !mine) {
      await enqueueWebhookFlowJob({
        v: 2,
        platform,
        botId,
        traceId,
        event,
        enqueuedAt: Date.now(),
        attempt: 1,
      });
      console.info(`[trace:${traceId}] [Webhook] Event enqueued for async flow`, { eventId: eventIdForLog(event) });
      results = [];
    } else {
      results = await runWebhookFlowPipeline({ platform, botId, event, bot, traceId, onAnswered, mine });
      console.info(`[trace:${traceId}] [Webhook] Event processed`, {
        eventId: eventIdForLog(event),
        eventType: event.type,
        flowResults: results.map((r) => ({
          flowId: r.flowId,
          matched: r.matched,
          executed: r.executed,
          duration: r.duration,
        })),
      });
    }

    await Promise.all([
      directory,
      community,
      claimed &&
        settleWebhookEvent(platform, botId, event.id).catch((e) =>
          console.warn(`[trace:${traceId}] [Webhook] settle dedupe failed`, e),
        ),
    ]);

    // 11. 记录执行结果（可选：存储到日志）
    console.log(`[trace:${traceId}] Event processed for bot ${botId}:`, {
      eventId: eventIdForLog(event),
      eventType: event.type,
      flowResults: results.map((r) => ({
        flowId: r.flowId,
        matched: r.matched,
        executed: r.executed,
        duration: r.duration,
      })),
    });

    } catch (processErr) {
      // 已经随响应送达的不再存
      if (rest && delivery && inbound?.open) {
        await saveLate(botId, delivery.openid, rest, true).catch((e) =>
          console.warn(`[trace:${traceId}] [Webhook] keep late reply failed`, e),
        );
      }
      if (inbound?.open) await putBackReplies(kept);
      if (claimed) {
        await releaseWebhookEvent(platform, botId, event.id).catch((e) =>
          console.warn(`[trace:${traceId}] [Webhook] release dedupe failed`, e),
        );
      }
      await adapter.getOrCreateBot(botConfig).finishEvent(event);
      throw processErr;
    }
    };

    // 12. 返回响应。平台等不到流程跑完时先响应，剩下的在后台继续
    const respond = () => nextResponseFromWebhook(adapter.getWebhookResponse(rawData as any));
    const logBackgroundError = (error: unknown) =>
      console.error(`[trace:${traceId}] [Webhook] background processing failed`, { platform, botId, error: errorForLog(error) });
    const ackWithinMs = adapter.ackWithin(rawData);
    if (ackWithinMs === 0) {
      after(() => processEvent().catch(logBackgroundError));
      return respond();
    }
    let onAnswered = () => {};
    const answered = new Promise<void>((resolve) => (onAnswered = resolve));
    const work = processEvent(() => onAnswered());
    if (delivery && inbound && !dedupeAfterSuccess) {
      const sender = { type: 'private' as const, userId: delivery.openid };
      return (await holdFirst(delivery, inbound, { answered, work }, (text) =>
        adapter.getOrCreateBot(botConfig).sendMessage(sender, [{ type: 'text', data: { text } }]),
      )) as NextResponse;
    }
    if (ackWithinMs == null) {
      await work;
      return respond();
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finished = await Promise.race([
      work.then(() => true),
      new Promise<false>((resolve) => {
        timer = setTimeout(() => resolve(false), ackWithinMs - (Date.now() - receivedAt));
      }),
    ]).finally(() => clearTimeout(timer));
    if (!finished) after(work.catch(logBackgroundError));
    const response = respond();
    // 响应已经定下来，之后的回复改走平台的发消息接口
    const passive = wechatMpPassiveReplyStorage.getStore();
    if (passive) passive.open = false;
    return response;
    };

    if (platform === 'wechat_mp') {
      const cfg = botConfig.config || {};
      const aes = String(cfg.encodingAESKey || '').trim();
      return await wechatMpPassiveReplyStorage.run(
        {
          inboundFields: rawData as Record<string, string>,
          token: String(cfg.token || '').trim(),
          appId: String(cfg.appId || '').trim(),
          encodingAESKey: aes,
          encrypted: !!aes && /<Encrypt>/.test(bodyText),
          open: !webhookAsync,
        },
        () => continueWebhook(rawData)
      );
    }

    if (parts) {
      let failed: NextResponse | null = null;
      for (const part of parts) {
        const response = await continueWebhook(part);
        if (!response.ok) failed ??= response;
      }
      // 有一个没处理好就让平台重发，已经处理过的会按编号跳过
      return failed ?? nextResponseFromWebhook(adapter.getWebhookResponse());
    }
    return await continueWebhook(rawData);
  } catch (error) {
    console.error(`[trace:${traceId}] [Webhook] error`, { platform, botId, error: errorForLog(error) });
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    );
  }
}

/**
 * 处理 GET 请求（某些平台用于验证 webhook）
 */
export async function GET(request: NextRequest, { params }: RouteParams) {
  const resolvedParams = await params;
  const { platform, bot_id: botId } = resolvedParams;

  try {
    const adapter = adapterRegistry.get(platform);
    if (!adapter) {
      return NextResponse.json(
        { error: 'Platform not supported' },
        { status: 404 }
      );
    }

    const botConfig = await storage.getBot(botId);
    if (!botConfig) {
      return NextResponse.json({ error: 'Bot not found' }, { status: 404 });
    }
    if (botConfig.platform !== platform) {
      return NextResponse.json({ error: 'Platform mismatch' }, { status: 400 });
    }

    const searchParams = request.nextUrl.searchParams;
    const query: Record<string, string> = {};
    searchParams.forEach((value, key) => {
      query[key] = value;
    });

    const getResult = adapter.handleWebhookGet?.(query, botConfig.config || {});
    if (getResult) {
      if ((getResult.status ?? 200) < 300) await markWebhookSeen(botId);
      if (getResult.type === 'plain') {
        return new NextResponse(getResult.body, {
          status: getResult.status ?? 200,
          headers: {
            'Content-Type': 'text/plain; charset=utf-8',
            ...getResult.headers,
          },
        });
      }
      return NextResponse.json(getResult.body, {
        status: getResult.status ?? 200,
        headers: getResult.headers,
      });
    }

    return NextResponse.json({
      status: 'ok',
      platform,
      botId,
    });
  } catch (error) {
    console.error(`Webhook GET error for ${platform}/${botId}:`, error);
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    );
  }
}
