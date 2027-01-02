import { redirect } from 'next/navigation';

// Single parties are at /stream/:id; this is the list.
export default function Page() {
  redirect('/streams');
}
