import type { Metadata } from 'next';
import { ForgotPasswordForm } from '../../components/auth/ForgotPasswordForm';

export const metadata: Metadata = {
  title: 'Forgot Password — MAHI Browser',
  description: 'Request a secure password reset link for your MAHI Cloud account.',
  robots: { index: false, follow: false },
};

export default function ForgotPasswordPage() {
  return <ForgotPasswordForm />;
}
