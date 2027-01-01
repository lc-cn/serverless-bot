'use client';

import { ScrollText } from 'lucide-react';
import { GroupCard, type GroupCardProps } from './group-card';

/** 群聊总结。外框已经接好，打开后要填的内容写在 GroupCard 里面 */
export function SummaryCard(props: GroupCardProps<'summary'>) {
  return <GroupCard card="summary" icon={ScrollText} {...props} />;
}
