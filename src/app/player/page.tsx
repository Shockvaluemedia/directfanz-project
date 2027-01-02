import { redirect } from 'next/navigation';

// Songs and films play on their own content page.
export default function Page() {
  redirect('/feed');
}
