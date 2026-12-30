import type { BillingSettings, BillingSku } from '../billing-settings';
import { afdian } from './afdian';
import type { PaymentChannel } from './types';

const CHANNELS = { afdian } satisfies Record<string, PaymentChannel>;
export type ChannelName = keyof typeof CHANNELS;

export const CHANNEL_NAMES = Object.keys(CHANNELS) as ChannelName[];

export function getChannel(name: string): PaymentChannel | null {
  return Object.hasOwn(CHANNELS, name) ? CHANNELS[name as ChannelName] : null;
}

/** 能买这个规格的渠道；没有时返回 null */
export function channelFor(settings: BillingSettings, sku: BillingSku): ChannelName | null {
  return CHANNEL_NAMES.find((name) => CHANNELS[name].ready(settings) && CHANNELS[name].checkoutUrl(sku, '') !== null) ?? null;
}
