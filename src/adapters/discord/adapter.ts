import { z } from 'zod';
import { Adapter, FormUISchema, AdapterFeature, WebhookResponse } from '@/core/adapter';
import type { AdapterSetupGuideDefinition } from '@/core/adapter-setup-guide';
import { DiscordBot } from './bot';
import type { BotConfig, BotEvent } from '@/types';
import { EPHEMERAL, isAppEvent, isChinese, isHidden, opensForm, parseAppEvent, parseInteraction, sayForm, type Interaction } from './interaction';
import { GATEWAY_SIGNATURE, isGatewayEvent, parseGatewayEvent, verifyGateway } from './gateway';
import { rejectMissingSecret } from '@/lib/webhook/verify-secret';
import { DiscordEd25519 } from '@/lib/crypto/ed25519';

export class DiscordAdapter extends Adapter {
  /** Discord 要求 3 秒内响应：先回“正在思考”，再运行流程 */
  readonly ackWithinMs = 0;

  /** 长连接收到的没有人在等，等流程跑完再收下一条，消息多时不会一起压过来 */
  ackWithin(raw: unknown): number {
    return isGatewayEvent(raw) ? 15_000 : this.ackWithinMs;
  }

  constructor() {
    super('discord', 'Discord', 'Discord Bot API 适配器', '🎮');
  }

  getAdapterConfigSchema(): z.ZodSchema {
    return z.object({});
  }

  getBotConfigSchema(): z.ZodSchema {
    return z.object({
      token: z.string().min(1),
      publicKey: z.string().min(1),
    });
  }

  getAdapterConfigUISchema(): FormUISchema {
    return { fields: [] };
  }

  getSetupGuide(): AdapterSetupGuideDefinition | null {
    return {
      namespace: 'discord',
      sectionTitleKey: 'getCredentialsTitle',
      steps: [
        { titleKey: 'step1Title', body: { kind: 'rich', messageKey: 'step1Body' } },
        { titleKey: 'step2Title', body: { kind: 'plain', messageKey: 'step2Body' } },
        { titleKey: 'step3Title', body: { kind: 'plain', messageKey: 'step3Body' } },
        { titleKey: 'step4Title', body: { kind: 'plain', messageKey: 'step4Body' } },
      ],
      tipKey: 'tip',
    };
  }

  getBotConfigUISchema(): FormUISchema {
    return {
      fields: [
        {
          name: 'token',
          label: 'Bot Token',
          type: 'password',
          required: true,
          placeholder: '从 Discord Developer Portal 获取',
        },
        {
          name: 'publicKey',
          label: 'Public Key',
          type: 'password',
          required: true,
          placeholder: '从 Discord Developer Portal 获取',
        },
      ],
    };
  }

  createBot(config: BotConfig): DiscordBot {
    return new DiscordBot(config);
  }

  async parseEvent(botId: string, rawData: unknown, _headers: Record<string, string>): Promise<BotEvent | null> {
    if (isGatewayEvent(rawData)) return parseGatewayEvent(botId, rawData);
    return isAppEvent(rawData) ? parseAppEvent(botId, rawData) : parseInteraction(botId, rawData as Interaction);
  }

  async verifyWebhook(
    rawData: unknown,
    headers: Record<string, string>,
    config: Record<string, unknown>,
    _query?: Record<string, string>
  ): Promise<boolean> {
    if (headers[GATEWAY_SIGNATURE]) return verifyGateway(String(config.token ?? ''), headers, typeof rawData === 'string' ? rawData : JSON.stringify(rawData));
    const publicKey = (config.publicKey as string | undefined)?.trim();
    if (!publicKey) return rejectMissingSecret('Discord', 'Public Key');

    // 参考: https://discord.com/developers/docs/interactions/receiving-and-responding#security-and-authorization
    const signature = headers['x-signature-ed25519'];
    const timestamp = headers['x-signature-timestamp'];
    if (!signature || !timestamp) {
      console.error('[Discord] Missing signature or timestamp headers');
      return false;
    }

    // rawData 必须是原始的 JSON 字符串，不能是解析后的对象
    const body = typeof rawData === 'string' ? rawData : JSON.stringify(rawData);
    const isValid = DiscordEd25519.verify(publicKey, signature, timestamp, body);
    if (!isValid) console.error('[Discord] Webhook signature mismatch');
    return isValid;
  }

  /** 参考 https://docs.discord.com/developers/interactions/receiving-and-responding */
  getWebhookResponse(raw?: Interaction): WebhookResponse {
    // “被安装”这类通知只要一个不带内容的 204
    if (isAppEvent(raw) || isGatewayEvent(raw)) return { status: 204, body: null };
    return { status: 200, body: this.answerTo(raw), headers: { 'Content-Type': 'application/json' } };
  }

  private answerTo(it?: Interaction): object {
    if (it?.type === 1) return { type: 1 };
    // 不会运行流程的交互要直接答复，否则会一直显示“正在思考”
    if (it?.type === 4) return { type: 8, data: { choices: [] } };
    if (it?.type === 2 && it.data?.type === 4) return { type: 4, data: { content: '暂不支持这种命令', flags: EPHEMERAL } };
    if (it && opensForm(it)) return { type: 9, data: sayForm(isChinese(it.locale)) };
    // 先回“正在思考”，只有对方看得到的从这里就要说明
    return { type: 5, ...(it && isHidden(it) ? { data: { flags: EPHEMERAL } } : {}) };
  }

  getSupportedFeatures(): AdapterFeature[] {
    return ['message', 'group', 'user', 'file', 'recall', 'notice', 'reaction'];
  }
}
