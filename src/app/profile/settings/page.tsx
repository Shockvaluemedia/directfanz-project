import { redirect } from 'next/navigation';

// All settings live on one page now.
export default function OldSettingsPage() {
  redirect('/settings');
}
