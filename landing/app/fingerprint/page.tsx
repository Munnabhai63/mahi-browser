import type { Metadata } from 'next';
import CanonicalRedirect from '../../components/CanonicalRedirect';

export const metadata: Metadata = {
  title: 'Fingerprint Protection — MAHI Browser',
  alternates: { canonical: '/fingerprints' },
  robots: { index: false, follow: true },
};

export default function FingerprintRedirectPage() {
  return <CanonicalRedirect to="/fingerprints" label="Fingerprint Architecture" />;
}
