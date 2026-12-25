import type { ReactNode } from 'react';

const LINK = /(https?:\/\/[^\s<>"'“”‘’（）()，。；！？、]+[^\s<>"'“”‘’（）()，。；！？、.,;:!?])/g;

/** 网址变成能点的链接，其余原样显示 */
export function RichText({ text }: { text: string }): ReactNode {
  return text.split(LINK).map((part, i) =>
    i % 2 ? (
      <a key={i} href={part} target="_blank" rel="noopener noreferrer nofollow">
        {part}
      </a>
    ) : (
      part
    ),
  );
}
