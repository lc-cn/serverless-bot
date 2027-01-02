import { z } from 'zod';
import { groupHookKind } from '@/lib/bots/hook-notice';
import { openString, sealString } from '@/lib/crypto/secret-box';
import { generateId } from '@/lib/shared/utils';
import { keyOfTarget, MAX_TARGETS, type PublicTarget } from './target-rules';

export { MAX_TARGETS, type PublicTarget };

const SEAL = 'notice-target';
const name = z.string().trim().max(200).default('');
const id = z.string().trim().min(1).max(200);

/** 存起来的收件人。飞书、企业微信、钉钉的地址本身就是钥匙，加密后存，id 只用来认出是哪一个 */
export const TargetSchema = z.union([
  z.object({ type: z.enum(['private', 'group']), id, name }),
  z.object({ type: z.literal('hook'), id, name, address_enc: z.string().min(1).max(4000) }),
]);
export type Target = z.infer<typeof TargetSchema>;

/** 页面交上来的收件人：已经存过的群地址只带 id，新填的带 address */
export const TargetInputSchema = z.union([
  z.object({ type: z.enum(['private', 'group']), id, name }),
  z.object({ type: z.literal('hook'), id: id.optional(), name, address: z.string().trim().max(500).optional() }),
]);
export type TargetInput = z.infer<typeof TargetInputSchema>;

/** 换成要存的样子，重复的只留一个。认不出的地址、找不到的旧地址返回 null */
export function sealTargets(inputs: TargetInput[], saved: readonly Target[] = []): Target[] | null {
  const out = new Map<string, Target>();
  for (const x of inputs) {
    let target: Target;
    if (x.type !== 'hook') target = { type: x.type, id: x.id, name: x.name };
    else if (x.address) {
      if (!groupHookKind(x.address)) return null;
      target = { type: 'hook', id: generateId(), name: x.name, address_enc: sealString(x.address, SEAL) };
    } else {
      const old = saved.find((s) => s.type === 'hook' && s.id === x.id);
      if (old?.type !== 'hook') return null;
      target = { ...old, name: x.name || old.name };
    }
    if (!out.has(keyOfTarget(target))) out.set(keyOfTarget(target), target);
  }
  return out.size && out.size <= MAX_TARGETS ? [...out.values()] : null;
}

export const openAddress = (target: Extract<Target, { type: 'hook' }>): string => openString(target.address_enc, SEAL);

/** 给页面看的，不带地址 */
export const publicTarget = ({ type, id: key, name: label }: Target): PublicTarget => ({ type, id: key, name: label });

type StepConfig = { target?: unknown; targets?: unknown };

/**
 * 步骤里写的收件人。target 是给旧版本认的第一个，targets 是全部；
 * 两边对不上时，是在流程页面或旧版本里改过 target，以它为准。
 */
export function targetsOf({ target, targets }: StepConfig): Target[] {
  const all = z.array(TargetSchema).min(1).max(MAX_TARGETS).safeParse(targets).data;
  const first = TargetSchema.safeParse(target).data;
  const same = all && firstPeer(all);
  if (all && (first ? same && keyOfTarget(same) === keyOfTarget(first) : !same)) return all;
  return first ? [first] : [];
}

const firstPeer = (targets: readonly Target[]) => targets.find((t) => t.type !== 'hook');

export function toStepConfig(targets: Target[]): StepConfig {
  const first = firstPeer(targets);
  return { ...(first ? { target: first } : {}), ...(targets.length > 1 || !first ? { targets } : {}) };
}
