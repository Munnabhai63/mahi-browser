import type { Metadata } from 'next';
import { LoginClient } from '../../components/auth/LoginClient';

export const metadata: Metadata = {
  title: 'Sign In to Cloud Portal',
  description:
    'Sign in to your MAHI Browser cloud portal via email or Google Workspace OAuth to manage team workspaces, licenses, and desktop session handoff.',
  robots: {
    index: false,
    follow: false,
  },
  alternates: {
    canonical: '/login',
  },
};

export default function LoginPage() {
  return <LoginClient />;
}
