// build-stamp (FR-11) · STUDENT_TAG · AI_MODE · short commit · server UTC time · VAST_INSTANCE_ID (gpu mode)
import { getBuildStamp } from '@/lib/auth';

export default function BuildStamp() {
  const b = getBuildStamp();
  const parts = [b.studentTag, b.aiMode, b.commit, b.utc];
  if (b.aiMode !== 'mock' && b.vastInstanceId) parts.push(`vast:${b.vastInstanceId}`);
  return (
    <footer data-testid="build-stamp" className="build-stamp">
      {parts.join(' · ')}
    </footer>
  );
}
