import type { Metadata } from 'next';
import { SignupClient } from '../../components/auth/SignupClient';

export const metadata: Metadata = {
  title: 'Create Account — 15 Free Profiles',
  description:
    'Create your free MAHI Browser account for 15 local Chromium and Camoufox anti-detect profiles with no credit card required.',
  robots: {
    index: false,
    follow: false,
  },
  alternates: {
    canonical: '/signup',
  },
};

export default function SignupPage() {
  return <SignupClient />;
}
