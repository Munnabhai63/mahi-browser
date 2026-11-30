import type { Metadata } from 'next';
import CanonicalRedirect from '../../components/CanonicalRedirect';

export const metadata: Metadata = {
  title: 'About Company & Leadership',
  alternates: { canonical: '/company' },
  robots: { index: false, follow: true },
};

export default function AboutRedirectPage() {
  return <CanonicalRedirect to="/company" label="Company & Leadership" />;
}
