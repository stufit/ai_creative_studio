import { Suspense } from 'react';
import { ProductNew } from '../../../../components/catalog/ProductNew';
import { Loading } from '../../../../components/ui';

/** W06 product registration: Coupang URL (manual, no page request) / own photos (§5.6, §6.2). `?productId=` = new version. */
export default function Page() {
  return <Suspense fallback={<Loading />}><ProductNew /></Suspense>;
}
