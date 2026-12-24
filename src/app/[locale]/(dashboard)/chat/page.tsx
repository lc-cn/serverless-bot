import { requireAuth } from '@/lib/auth/permissions';
import { storage } from '@/lib/persistence';
import { SandboxChatClient } from '@/components/chat/sandbox-chat-client';

export default async function ChatSandboxPage() {
  const { user: u } = await requireAuth();
  const bots = (await storage.getBots(u.id)).map(({ id, name }) => ({ id, name }));
  const userDisplayName = u.name?.trim() || u.email?.split('@')[0]?.trim() || 'User';

  return (
    <div className="mb-6 flex h-[min(720px,calc(100dvh-9.5rem))] min-h-[min(480px,calc(100dvh-9.5rem))] flex-col py-3 sm:py-4">
      <SandboxChatClient userDisplayName={userDisplayName} bots={bots} />
    </div>
  );
}
