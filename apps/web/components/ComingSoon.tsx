import { EmptyState, PageHeader } from './ui';

/** Placeholder for a screen that a feature task fills in (docs/PLATFORM_WEB_DESIGN.md §10). */
export function ComingSoon({ title, task }: { title: string; task: string }) {
  return (
    <>
      <PageHeader title={title} />
      <EmptyState title="준비 중인 화면입니다">{task}</EmptyState>
    </>
  );
}
