import type { Metadata } from 'next';
import { AdminPage, ChoiceLink } from '@/components/stage/admin';
import { ReportCard } from '@/components/stage/report-card';
import { listReports, REPORT_STATUSES, REPORTS_PAGE_SIZE, type ReportStatus } from '@/lib/reports';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = { title: 'Reports | DirectFanz admin' };

const LABELS: Record<ReportStatus, string> = {
  pending: 'New',
  reviewing: 'Being looked at',
  resolved: 'Resolved',
  dismissed: 'Dismissed',
};

export default async function AdminModerationPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string | string[]; page?: string | string[] }>;
}) {
  const query = await searchParams;
  const status = REPORT_STATUSES.find(value => value === query.status) ?? 'pending';
  const page = Math.min(Math.max(1, Math.floor(Number(query.page)) || 1), 100_000);
  const { reports, stats, total } = await listReports({
    status,
    offset: (page - 1) * REPORTS_PAGE_SIZE,
  });
  const link = (to: number) => `/admin/moderation?status=${status}&page=${to}`;

  return (
    <AdminPage current='/admin/moderation' title='Reports'>
      {stats.highPriority > 0 && (
        <p className='mt-4 text-stage-ember'>
          {stats.highPriority === 1
            ? '1 open report is high priority.'
            : `${stats.highPriority} open reports are high priority.`}
        </p>
      )}
      <nav aria-label='Status' className='mt-6 flex flex-wrap gap-2'>
        {REPORT_STATUSES.map(value => (
          <ChoiceLink
            key={value}
            href={`/admin/moderation?status=${value}`}
            current={value === status ? 'true' : undefined}
          >
            {LABELS[value]} ({stats[value]})
          </ChoiceLink>
        ))}
      </nav>

      {reports.length === 0 ? (
        <p className='mt-10 text-stage-muted'>
          {total > 0 ? 'There is nothing on this page.' : 'No reports here.'}
        </p>
      ) : (
        <ul className='mt-8 space-y-4'>
          {reports.map(report => (
            <li key={report.id}>
              <ReportCard report={report} />
            </li>
          ))}
        </ul>
      )}

      {(page > 1 || total > page * REPORTS_PAGE_SIZE) && (
        <nav aria-label='Pages' className='mt-8 flex gap-2'>
          {page > 1 && <ChoiceLink href={link(page - 1)}>Previous</ChoiceLink>}
          {total > page * REPORTS_PAGE_SIZE && <ChoiceLink href={link(page + 1)}>Next</ChoiceLink>}
        </nav>
      )}
    </AdminPage>
  );
}
