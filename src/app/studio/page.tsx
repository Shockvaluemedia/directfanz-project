import { redirect } from 'next/navigation';

// Going live starts from the artist's listening parties.
export default function Page() {
  redirect('/dashboard/artist/livestreams');
}
