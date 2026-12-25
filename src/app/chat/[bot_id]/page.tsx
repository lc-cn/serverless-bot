import type { Metadata } from 'next';
import { headers } from 'next/headers';
import { ChatWindow } from '@/components/webchat/chat-window';
import { imagePath } from '@/lib/bots/reply-extras';
import { getPublicAppUrl } from '@/lib/runtime/public-url';
import { loadWebChat } from '@/lib/webchat/open-bot';
import en from '@/messages/en.json';
import zhCN from '@/messages/zh-CN.json';

type Props = { params: Promise<{ bot_id: string }>; searchParams: Promise<{ embed?: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const look = await loadWebChat((await params).bot_id);
  if (!look) return { robots: { index: false } };
  const image = look.logo && `${getPublicAppUrl()}${imagePath(look.logo)}`;
  const description = look.subtitle || look.about.slice(0, 120) || undefined;
  return { title: look.title, description, robots: { index: false }, openGraph: { title: look.title, description, images: image ? [image] : undefined } };
}

/** 客服页：直接把链接发给客人就能聊。放在客户网站上的窗口打开的也是它，带着 embed */
export default async function ChatPage({ params, searchParams }: Props) {
  const { bot_id: botId } = await params;
  const embed = (await searchParams).embed === '1';
  const zh = /^\s*zh/i.test((await headers()).get('accept-language') ?? 'zh');
  const locale = zh ? 'zh-CN' : 'en';
  const texts = (zh ? zhCN : en).WebChat;
  const look = await loadWebChat(botId);
  return (
    <html lang={locale}>
      <body style={{ margin: 0, height: '100dvh', background: 'transparent' }}>
        {look ? (
          <ChatWindow botId={botId} look={look} texts={texts} locale={locale} mode={embed ? 'embed' : 'page'} />
        ) : (
          <main style={{ display: 'grid', height: '100%', placeItems: 'center', padding: 24, textAlign: 'center' }}>
            <p>{texts.notFound}</p>
          </main>
        )}
      </body>
    </html>
  );
}
