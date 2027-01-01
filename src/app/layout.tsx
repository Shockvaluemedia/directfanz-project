import type { Metadata, Viewport } from 'next';
import { headers } from 'next/headers';
import { GeistSans } from 'geist/font/sans';
import { GeistMono } from 'geist/font/mono';
import './globals.css';
import AuthSessionProvider from '@/components/providers/session-provider';
import { WebSocketClientProvider } from '@/components/providers/WebSocketClientProvider';
import { Toaster } from 'react-hot-toast';
import { ToastProvider } from '@/components/ui/toast';
// Temporarily disabled for debugging
// import { generateCSP } from '@/lib/security'
import CookieNotice from '@/components/ui/cookie-notice';
import StaticHeader from '@/components/navigation/StaticHeader';
import StaticBreadcrumbs from '@/components/navigation/StaticBreadcrumbs';
import ErrorBoundary from '@/components/ErrorBoundary';

// Generate CSP directives - DISABLED FOR DEBUGGING
// const csp = generateCSP();

export const metadata: Metadata = {
  title: 'DirectFanz: music and film, straight from the artist',
  description:
    'Buy drops, join listening parties and support artists directly with a monthly membership.',
  // Temporarily disabled security headers for debugging
  // other: {
  //   'Content-Security-Policy': csp,
  //   'X-Content-Type-Options': 'nosniff',
  //   'X-Frame-Options': 'DENY',
  //   'X-XSS-Protection': '1; mode=block',
  //   'Referrer-Policy': 'strict-origin-when-cross-origin',
  //   'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  // },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  maximumScale: 5,
  themeColor: '#07070A',
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  // Reading request headers renders every page per request, so each response
  // carries the CSP nonce that middleware generated (see src/middleware.ts).
  await headers();
  return (
    <html lang='en' className={`${GeistSans.variable} ${GeistMono.variable}`}>
      <body className='font-sans antialiased'>
        <AuthSessionProvider>
          <ToastProvider>
            <WebSocketClientProvider>
              <ErrorBoundary>
                <div className='flex flex-col min-h-screen'>
                  <StaticHeader />
                  <main className='flex-1'>
                    <StaticBreadcrumbs />
                    {children}
                  </main>
                </div>
              </ErrorBoundary>
            </WebSocketClientProvider>
            <CookieNotice />
            <Toaster position='top-center' />
          </ToastProvider>
        </AuthSessionProvider>
      </body>
    </html>
  );
}
