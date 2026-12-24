import { describe, expect, it } from 'vitest';
import { splitText, utf8Bytes } from './split-text';

describe('splitText', () => {
  it('没超过上限时原样返回', () => {
    expect(splitText('你好', 10)).toEqual(['你好']);
    expect(splitText('', 10)).toEqual(['']);
  });

  it('每段都不超过上限，内容不丢', () => {
    const text = 'a'.repeat(4096) + 'b'.repeat(10);
    const parts = splitText(text, 4096);
    expect(parts.map((p) => p.length)).toEqual([4096, 10]);
    expect(parts.join('')).toBe(text);
  });

  it('优先在换行处断开', () => {
    expect(splitText('12345678\nabcdef', 10)).toEqual(['12345678', 'abcdef']);
  });

  it('按字节计算时不拆开汉字和表情', () => {
    const parts = splitText('汉字😀汉字', 10, utf8Bytes);
    expect(parts.join('')).toBe('汉字😀汉字');
    expect(parts.every((p) => utf8Bytes(p) <= 10)).toBe(true);
  });
});
