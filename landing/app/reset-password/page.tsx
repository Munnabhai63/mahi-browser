import type { Metadata } from 'next';
import { ResetPasswordForm } from '../../components/auth/ResetPasswordForm';

export const metadata: Metadata = {
  title: 'Reset Password — MAHI Browser',
  description: 'Set a new password for your MAHI Cloud account.',
  robots: { index: false, follow: false },
};

export default function ResetPasswordPage() {
  return <ResetPasswordForm />;
}
