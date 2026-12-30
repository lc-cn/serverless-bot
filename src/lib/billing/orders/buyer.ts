import { listOAuthAccountsForUser } from '@/lib/persistence/data';

/** 用户关联的 OneID 用户编号，权益按它认人 */
export async function getSubjects(userId: string): Promise<string[]> {
  return (await listOAuthAccountsForUser(userId)).filter((a) => a.provider === 'profilehub').map((a) => a.providerAccountId);
}
