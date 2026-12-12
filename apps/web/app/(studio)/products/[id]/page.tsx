import { Suspense } from 'react';
import { ProductDetail } from '../../../../components/catalog/ProductDetail';
import { Loading } from '../../../../components/ui';

/** W06 product detail: versions, angle images, mask → derived cutout approval, claim candidates. */
export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <Suspense fallback={<Loading />}><ProductDetail id={id} /></Suspense>;
}
