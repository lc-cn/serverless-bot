import { beforeEach, describe, expect, it, vi } from 'vitest';

const upstream = vi.hoisted(() => vi.fn());
vi.mock('undici', async (original) => ({ ...(await original<object>()), fetch: upstream }));

import { safeFetch } from './safe-fetch';

describe('限制开启时的跳转', () => {
  beforeEach(() => upstream.mockReset());

  it.each(['http://127.0.0.1/x', 'http://[::1]/', 'http://169.254.169.254/', 'file:///etc/hosts'])(
    '拒绝跳到 %s',
    async (location) => {
      upstream.mockResolvedValueOnce(new Response(null, { status: 302, headers: { location } }));
      await expect(safeFetch('https://example.com/')).rejects.toThrow(/不允许访问|只支持/);
      expect(upstream).toHaveBeenCalledTimes(1);
    }
  );
});
