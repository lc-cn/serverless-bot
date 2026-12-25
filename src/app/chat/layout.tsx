import type { Viewport } from 'next';

export const viewport: Viewport = { width: 'device-width', initialScale: 1, viewportFit: 'cover', interactiveWidget: 'resizes-content' };

/** 访客看的页面，不带控制台的样式和文案 */
export default function ChatLayout({ children }: { children: React.ReactNode }) {
  return children;
}
