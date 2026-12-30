import { getTranslations } from 'next-intl/server';
import { LegalPage } from '@/components/legal/legal-page';

export async function generateMetadata() {
  return { title: (await getTranslations('Legal'))('refunds') };
}

export default function Page() {
  return <LegalPage page="refunds" />;
}
