import { redirect } from 'next/navigation';

// This page showed made-up conversations. Real ones are in /messages.
export default function ChatPage() {
  redirect('/messages');
}
