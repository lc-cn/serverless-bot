'use client';

import { PartyPopper } from 'lucide-react';
import { GroupCard, type GroupCardProps } from './group-card';

/** 迎接新人。外框已经接好，打开后要填的内容写在 GroupCard 里面 */
export function WelcomeCard(props: GroupCardProps<'welcome'>) {
  return <GroupCard card="welcome" icon={PartyPopper} {...props} />;
}
