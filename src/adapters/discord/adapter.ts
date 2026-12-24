import { z } from 'zod';
import { Adapter, FormUISchema, AdapterFeature, WebhookResponse } from '@/core/adapter';
import type { AdapterSetupGuideDefinition } from '@/core/adapter-setup-guide';
import { DiscordBot } from './bot';
import { BotConfig, BotEvent, MessageEvent, UserRole } from '@/types';
import { generateId } from '@/lib/shared/utils';
import { rejectMissingSecret } from '@/lib/webhook/verify-secret';
import { DiscordEd25519 } from '@/lib/crypto/ed25519';

const DISCORD_SETUP_WEBHOOK_EXAMPLE = 'https://yourserver.com/api/webhooks/discord';

export class DiscordAdapter extends Adapter {
  /** Discord 要求 3 秒内响应：先回“正在思考”，再运行流程 */
  readonly ackWithinMs = 0;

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
        { titleKey: 'step1Title', border: 'indigo', body: { kind: 'rich', messageKey: 'step1Body' } },
        { titleKey: 'step2Title', border: 'indigo', body: { kind: 'plain', messageKey: 'step2Body' } },
        { titleKey: 'step3Title', border: 'indigo', body: { kind: 'plain', messageKey: 'step3Body' } },
        { titleKey: 'step4Title', border: 'indigo', body: { kind: 'plain', messageKey: 'step4Body' } },
        {
          titleKey: 'step5Title',
          border: 'indigo',
          body: {
            kind: 'beforeCodeAfter',
            beforeKey: 'step5Before',
            codeSample: DISCORD_SETUP_WEBHOOK_EXAMPLE,
            afterKey: 'step5After',
          },
        },
        { titleKey: 'step6Title', border: 'green', body: { kind: 'rich', messageKey: 'step6Body' } },
      ],
      tipKey: 'tip',
      usage: {
        lines: [
          { kind: 'lead', key: 'usage1' },
          { kind: 'lead', key: 'usage2' },
          { kind: 'lead', key: 'usage3' },
          { kind: 'lead', key: 'usage4' },
          { kind: 'field', key: 'usage4BotToken' },
          { kind: 'field', key: 'usage4PublicKey' },
          { kind: 'lead', key: 'usage5' },
          { kind: 'lead', key: 'usage6' },
        ],
      },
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

  async parseEvent(botId: string, rawData: unknown, headers: Record<string, string>): Promise<BotEvent | null> {
    const interaction = rawData as any;

    if (interaction.type === 1) return null; // PING
    if (interaction.type === 4) return null; // APPLICATION_COMMAND_AUTOCOMPLETE
    if (interaction.type === 2 && interaction.data?.type === 1) {
      return this.parseCommandEvent(botId, interaction);
    }
    if (interaction.type === 3) {
      return this.parseComponentEvent(botId, interaction);
    }
    if (interaction.type === 5) {
      return this.parseModalSubmitEvent(botId, interaction);
    }
    return null;
  }

  /** 扁平化斜杠命令参数（含子命令嵌套）；叶子为 `name=value` */
  private flattenSlashOptions(options: unknown[] | undefined): string[] {
    const parts: string[] = [];
    for (const opt of options || []) {
      if (opt == null || typeof opt !== 'object') continue;
      const o = opt as { type?: number; name?: string; value?: unknown; options?: unknown[] };
      const t = o.type;
      if (t === 1 || t === 2) {
        if (o.name) parts.push(o.name);
        parts.push(...this.flattenSlashOptions(o.options));
      } else if (o.name != null) {
        const v = o.value;
        const vs = v === undefined || v === null ? '' : String(v);
        parts.push(`${o.name}=${vs}`);
      }
    }
    return parts;
  }

  /** Modal 表单项 type 4 的 custom_id / value */
  private flattenModalFields(components: unknown[] | undefined): Record<string, string> {
    const out: Record<string, string> = {};
    for (const row of components || []) {
      if (row == null || typeof row !== 'object') continue;
      const r = row as { type?: number; components?: unknown[] };
      if (r.type !== 1 || !Array.isArray(r.components)) continue;
      for (const c of r.components) {
        if (c == null || typeof c !== 'object') continue;
        const cell = c as { type?: number; custom_id?: string; value?: unknown };
        if (cell.type === 4 && cell.custom_id) {
          out[cell.custom_id] = String(cell.value ?? '');
        }
      }
    }
    return out;
  }

  private parseCommandEvent(botId: string, interaction: any): MessageEvent {
    const isGroup = !!interaction.guild_id;
    const cmdName = interaction.data?.name || '';
    const optParts = this.flattenSlashOptions(interaction.data?.options);
    const rawContent = (`/${cmdName} ${optParts.join(' ')}`).trim();

    return {
      id: interaction.id ? String(interaction.id) : generateId(),
      type: 'message',
      subType: isGroup ? 'group' : 'private',
      platform: 'discord',
      botId,
      timestamp: new Date().getTime(),
      sender: {
        userId: interaction.member?.user.id || interaction.user?.id || '',
        nickname: interaction.member?.user.username || interaction.user?.username || '',
        role: 'normal' as UserRole,
      },
      content: [{ type: 'text', data: { text: rawContent } }],
      rawContent,
      // 发消息用的是频道编号，不是服务器编号
      groupId: isGroup ? interaction.channel_id : undefined,
      guildId: interaction.guild_id,
      messageId: interaction.id,
      raw: interaction,
    };
  }

  private parseModalSubmitEvent(botId: string, interaction: any): MessageEvent {
    const isGroup = !!interaction.guild_id;
    const modalId = interaction.data?.custom_id || 'modal';
    const fields = this.flattenModalFields(interaction.data?.components);
    const fieldStr = Object.entries(fields)
      .map(([k, v]) => `${k}=${v}`)
      .join('&');
    const rawContent = fieldStr ? `modal:${modalId}|${fieldStr}` : `modal:${modalId}`;

    return {
      id: interaction.id ? String(interaction.id) : generateId(),
      type: 'message',
      subType: isGroup ? 'group' : 'private',
      platform: 'discord',
      botId,
      timestamp: new Date().getTime(),
      sender: {
        userId: interaction.member?.user.id || interaction.user?.id || '',
        nickname: interaction.member?.user.username || interaction.user?.username || '',
        role: 'normal' as UserRole,
      },
      content: [{ type: 'text', data: { text: rawContent } }],
      rawContent,
      // 发消息用的是频道编号，不是服务器编号
      groupId: isGroup ? interaction.channel_id : undefined,
      guildId: interaction.guild_id,
      messageId: interaction.id,
      raw: interaction,
    };
  }

  private parseComponentEvent(botId: string, interaction: any): MessageEvent {
    const isGroup = !!interaction.guild_id;

    return {
      id: interaction.id ? String(interaction.id) : generateId(),
      type: 'message',
      subType: isGroup ? 'group' : 'private',
      platform: 'discord',
      botId,
      timestamp: new Date().getTime(),
      sender: {
        userId: interaction.member?.user.id || interaction.user?.id || '',
        nickname: interaction.member?.user.username || interaction.user?.username || '',
        role: 'normal' as UserRole,
      },
      content: [{ type: 'text', data: { text: interaction.data?.custom_id || '' } }],
      rawContent: interaction.data?.custom_id || '',
      // 发消息用的是频道编号，不是服务器编号
      groupId: isGroup ? interaction.channel_id : undefined,
      guildId: interaction.guild_id,
      messageId: interaction.id,
      raw: interaction,
    };
  }

  async verifyWebhook(
    rawData: unknown,
    headers: Record<string, string>,
    config: Record<string, unknown>,
    _query?: Record<string, string>
  ): Promise<boolean> {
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

  getWebhookResponse(interaction?: any): WebhookResponse {
    // PING 返回 PONG (type: 1)；其他交互返回延迟响应 (type: 5)
    // 参考: https://discord.com/developers/docs/interactions/receiving-and-responding#responding-to-an-interaction
    let body: object = { type: interaction?.type === 1 ? 1 : 5 };
    // 不会运行流程的交互要直接答复，否则会一直显示“正在思考”
    if (interaction?.type === 4) body = { type: 8, data: { choices: [] } };
    if (interaction?.type === 2 && interaction.data?.type !== 1) {
      body = { type: 4, data: { content: '暂不支持这种命令', flags: 64 } };
    }
    return {
      status: 200,
      body,
      headers: { 'Content-Type': 'application/json' },
    };
  }

  getSupportedFeatures(): AdapterFeature[] {
    return ['message', 'group', 'user'];
  }
}
