import { storage } from '@/lib/persistence';
import { shownIdentity } from './admin';

export type UserListItem = {
  id: string;
  name: string;
  email?: string;
  image?: string;
  identity: 'emergency' | 'admin' | null;
  isActive: boolean;
  /** 没关联 ProfileHub 又不是应急管理员的，已经登录不了 */
  linked: boolean;
};

export async function listUsersForAdmin(): Promise<UserListItem[]> {
  return Promise.all(
    (await storage.getUsers()).map(async (user) => {
      const linked = (await storage.listOAuthAccountsForUser(user.id)).filter((a) => a.provider === 'profilehub');
      const identity = await shownIdentity(user, linked.map((a) => a.metadata));
      return { id: user.id, name: user.name, email: user.email, image: user.image, identity, isActive: user.isActive, linked: linked.length > 0 };
    }),
  );
}
