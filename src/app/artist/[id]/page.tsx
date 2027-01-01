import { redirect } from 'next/navigation';

// An artist has one public page, their membership page. This address is kept
// for older links and for checkouts that return here.
export default async function ArtistPage({ params }: { params: Promise<{ id: string }> }) {
  redirect(`/membership/${encodeURIComponent((await params).id)}`);
}
