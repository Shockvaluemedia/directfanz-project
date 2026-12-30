import { redirect } from 'next/navigation';

// A person's profile is edited in their settings.
export default function Page() {
  redirect('/settings');
}
