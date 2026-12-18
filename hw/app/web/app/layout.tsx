import type { ReactNode } from 'react';
import BuildStamp from '@/components/BuildStamp';
import Nav from '@/components/Nav';
import './globals.css';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'ShopSnap' };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="th">
      <body>
        <Nav />
        <div className="content">{children}</div>
        <BuildStamp />
      </body>
    </html>
  );
}
