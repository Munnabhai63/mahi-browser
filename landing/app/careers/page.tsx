import type { Metadata } from 'next';
import CanonicalRedirect from '../../components/CanonicalRedirect';

export const metadata: Metadata = {
  title: 'Careers at MAHI Browser — Engineering & Security Research',
  alternates: { canonical: '/company#careers' },
  robots: { index: false, follow: true },
};

export default function CareersRedirectPage() {
  return <CanonicalRedirect to="/company#careers" label="Careers at MAHI Browser" />;
}
