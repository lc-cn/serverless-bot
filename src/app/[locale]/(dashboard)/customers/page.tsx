import { getLocale, getTranslations } from 'next-intl/server';
import { CustomerFilters } from '@/components/customers/customer-filters';
import { CustomerTable } from '@/components/customers/customer-table';
import { ExportCustomers } from '@/components/customers/export-customers';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { EmptyState, PageHeader } from '@/components/ui/page';
import { Link } from '@/i18n/navigation';
import { BOT_ACCESS_PERM, listAccessibleBots, requireAnyPermission } from '@/lib/auth/permissions';
import { CUSTOMERS_PER_PAGE, findCustomers, withNames } from '@/lib/customers/list';
import { hasAnyPermission } from '@/lib/persistence';

/** 所有机器人的客户放在一起 */
export default async function CustomersPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { user } = await requireAnyPermission(BOT_ACCESS_PERM.read);
  const t = await getTranslations('Customers');
  const query = await searchParams;
  const one = (key: string) => (typeof query[key] === 'string' ? query[key] : '');
  const filter = { q: one('q').slice(0, 100), bot: one('bot'), tag: one('tag'), show: one('show') === 'details' ? 'details' : '' };
  const bots = (await listAccessibleBots()).map(({ id, name, platform }) => ({ id, name, platform }));
  const { people, tags, anyone } = await findCustomers(bots, { q: filter.q, bot: filter.bot, tag: filter.tag, detailsOnly: filter.show === 'details' });
  const pages = Math.max(1, Math.ceil(people.length / CUSTOMERS_PER_PAGE));
  const page = Math.min(pages, Math.max(1, Math.floor(Number(one('page'))) || 1));
  const rows = await withNames(people.slice((page - 1) * CUSTOMERS_PER_PAGE, page * CUSTOMERS_PER_PAGE), await getLocale());
  const active = Object.fromEntries(Object.entries(filter).filter(([, value]) => value));
  const pageLink = (to: number) => ({ pathname: '/customers', query: { ...active, ...(to > 1 && { page: to }) } });

  return (
    <div className="space-y-4">
      <PageHeader
        title={t('title')}
        description={t('description')}
        actions={people.length > 0 && hasAnyPermission(user.permissions || [], BOT_ACCESS_PERM.write) ? <ExportCustomers query={active} /> : undefined}
      />
      {anyone ? <CustomerFilters filter={filter} bots={bots} tags={tags} count={people.length} /> : null}
      <Card className="overflow-hidden p-0">
        {rows.length > 0 ? (
          <CustomerTable rows={rows} manyBots={bots.length > 1} />
        ) : (
          <div className="p-5">
            {anyone ? (
              <EmptyState
                title={t('noneTitle')}
                description={t('noneHint')}
                action={
                  <Button asChild variant="outline">
                    <Link href="/customers">{t('clear')}</Link>
                  </Button>
                }
              />
            ) : (
              <EmptyState title={t('emptyTitle')} description={t('emptyHint')} />
            )}
          </div>
        )}
      </Card>
      {pages > 1 ? (
        <nav className="flex items-center justify-center gap-3 text-sm" aria-label={t('page', { page, pages })}>
          {page > 1 ? (
            <Button asChild variant="outline" size="sm">
              <Link href={pageLink(page - 1)}>{t('prev')}</Link>
            </Button>
          ) : null}
          <span className="tabular-nums text-muted-foreground">{t('page', { page, pages })}</span>
          {page < pages ? (
            <Button asChild variant="outline" size="sm">
              <Link href={pageLink(page + 1)}>{t('next')}</Link>
            </Button>
          ) : null}
        </nav>
      ) : null}
    </div>
  );
}
