import { localizedRedirect } from '@/i18n/server-redirect';
import { requireAuth } from '@/lib/auth/permissions';

/** 设置并进了机器人页面，留着旧地址 */
export default async function BotEditPage({ params }: { params: Promise<{ platform: string; bot_id: string }> }) {
  await requireAuth();
  const { platform, bot_id } = await params;
  await localizedRedirect(`/adapter/${encodeURIComponent(platform)}/${encodeURIComponent(bot_id)}?tab=settings`);
}
