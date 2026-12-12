import { Suspense } from 'react';
import { WizardView } from '../../../components/create/WizardView';
import { Loading } from '../../../components/ui';

/** W05 creation wizard (docs/PLATFORM_WEB_DESIGN.md §5.5, P1-WEB-04). */
export default function Page() {
  return <Suspense fallback={<Loading />}><WizardView /></Suspense>;
}
