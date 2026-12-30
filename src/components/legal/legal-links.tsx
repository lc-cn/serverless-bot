import { useTranslations } from 'next-intl';
import { Link } from '@/i18n/navigation';
import { LEGAL } from '@/lib/legal-pages';

export function LegalLinks() {
  const t = useTranslations('Legal');
  return LEGAL.map((page) => (
    <Link key={page} href={`/${page}`} className="hover:text-foreground hover:underline">
      {t(page)}
    </Link>
  ));
}
