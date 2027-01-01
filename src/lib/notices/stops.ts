import { readPlatformSettings } from '@/lib/platform-settings';

/** 管理员停掉了：全部、这个人的或这一条 */
export async function isStopped(ownerId: string, notice?: { stopped: boolean } | null): Promise<boolean> {
  const { noticesEnabled, noticesStoppedUsers } = await readPlatformSettings();
  return Boolean(notice?.stopped) || !noticesEnabled || noticesStoppedUsers.includes(ownerId);
}
