import { redirect } from 'next/navigation';

// Uploading lives in the artist dashboard.
export default function Page() {
  redirect('/dashboard/artist/upload');
}
