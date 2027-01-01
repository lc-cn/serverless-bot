'use client';

import { ShieldCheck } from 'lucide-react';
import { GroupCard, type GroupCardProps } from './group-card';

/** 清理违规。外框已经接好，打开后要填的内容写在 GroupCard 里面 */
export function CleanupCard(props: GroupCardProps<'cleanup'>) {
  return <GroupCard card="cleanup" icon={ShieldCheck} {...props} />;
}
