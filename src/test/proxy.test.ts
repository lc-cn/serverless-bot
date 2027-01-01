// @vitest-environment node
import { NextRequest, NextResponse } from 'next/server';
import { expect, it, vi } from 'vitest';

vi.mock('next-intl/middleware', () => ({ default: () => () => NextResponse.next() }));
import proxy from '@/proxy';

const open = (path: string) => proxy(new NextRequest(`http://localhost:3000${path}`)).headers.get('location');

it('没登录时：邀请链接直接看得到，控制台要先登录并且登录后回来', () => {
  expect(open('/zh-CN/join/abc')).toBeNull();
  expect(open('/zh-CN/dashboard')).toBe('http://localhost:3000/zh-CN/sign-in?callbackUrl=%2Fzh-CN%2Fdashboard');
});
