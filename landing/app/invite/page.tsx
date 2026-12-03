import type { Metadata } from 'next';
import { InviteAcceptClient } from '../../components/auth/InviteAcceptClient';

export const metadata: Metadata = {
  title: 'Workspace Invitation — MAHI Browser',
  description: 'Join a shared MAHI Browser team workspace.',
  robots: {
    index: false,
    follow: false,
  },
  alternates: {
    canonical: '/invite',
  },
};

export default function InvitePage() {
  return <InviteAcceptClient />;
}
