import { requirePageRole } from '@/lib/auth';
import ResultsClient from './ResultsClient';

export const dynamic = 'force-dynamic';

export default async function ResultsPage() {
  const user = await requirePageRole('submitter', 'reviewer');
  return <ResultsClient reviewer={user.role === 'reviewer'} />;
}
