import { redirect } from 'next/navigation';

// Old address of a direct conversation; links to it still work.
export default async function ChatPage({ params }: { params: Promise<{ userId: string }> }) {
  redirect(`/messages?with=${encodeURIComponent((await params).userId)}`);
}
