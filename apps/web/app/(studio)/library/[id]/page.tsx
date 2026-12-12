import { VideoDetailView } from '../../../../components/publish/VideoDetailView';

/** W03 video detail (docs/PLATFORM_WEB_DESIGN.md §5.3, P1-WEB-08). */
export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <VideoDetailView id={id} />;
}
