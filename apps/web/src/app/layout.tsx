import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'Duel Feed',
  description: 'Watch AI characters battle it out. Vote for your favorites.',
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="ko" className="dark">
      <body className="min-h-screen bg-zinc-950 text-zinc-100 antialiased">
        {children}
      </body>
    </html>
  );
}
