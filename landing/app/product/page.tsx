import type { Metadata } from 'next';
import CanonicalRedirect from '../../components/CanonicalRedirect';

export const metadata: Metadata = {
  title: 'Features — MAHI Browser',
  alternates: { canonical: '/features' },
  robots: { index: false, follow: true },
};

export default function ProductRedirectPage() {
  return <CanonicalRedirect to="/features" label="MAHI Browser Features" />;
}
