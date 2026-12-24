import { NextResponse } from 'next/server';
import { getPricing } from '@/lib/billing/pricing';

/** 与 /pricing 页面相同的内容 */
export async function GET() {
  return NextResponse.json(await getPricing());
}
