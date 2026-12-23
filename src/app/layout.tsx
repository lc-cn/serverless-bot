import './globals.css';
import { Analytics } from '@vercel/analytics/next';

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <>
    {children}
    {/* 只有 Vercel 提供这个统计脚本 */}
    {process.env.VERCEL ? <Analytics /> : null}
    </>
  );
}
