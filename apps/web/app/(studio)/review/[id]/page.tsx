import { ReviewScreen } from '../../../../components/review/ReviewScreen';

/** W08 검수·피드백·승인 (docs/PLATFORM_WEB_DESIGN.md §5.8); mobile approval P1-WEB-07. */
export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <ReviewScreen projectId={id} />;
}
