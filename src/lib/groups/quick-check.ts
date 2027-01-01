import type { MessageEvent } from '@/types';
import type { CleanupSettings } from './cleanup-settings';
import { breaksRules } from './guard';
import { communityIdOf } from './ids';
import { getGroupSettings } from './settings';

const FRESH_MS = 30_000;
const MAX_GROUPS = 2_000;

/** 长连接的消息太多、要丢掉一些时，看哪些像违规的要留下。设置提前读好，检查时不等 */
export class QuickCheck {
  private rules = new Map<string, { at: number; cleanup?: CleanupSettings }>();

  constructor(private readonly botId: string) {}

  /** 收到一个群的消息时调用，在后台读好它的设置 */
  prepare(communityId: string): void {
    const known = this.rules.get(communityId);
    if (known && Date.now() - known.at < FRESH_MS) return;
    if (this.rules.size >= MAX_GROUPS) this.rules.clear();
    const entry = { at: Date.now(), cleanup: known?.cleanup };
    this.rules.set(communityId, entry);
    getGroupSettings(this.botId, communityId).then(
      ({ cleanup }) => (entry.cleanup = cleanup.enabled ? cleanup : undefined),
      () => undefined,
    );
  }

  hits(event: MessageEvent | null): boolean {
    const id = event && communityIdOf(event);
    const cleanup = id ? this.rules.get(id)?.cleanup : undefined;
    return Boolean(event && cleanup && breaksRules(event, cleanup));
  }
}
