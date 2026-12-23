/** 测试用：在 fetch 层模拟 Upstash REST，让测试走真实的 @upstash/redis 客户端 */
type Entry = { value: string | string[] | Map<string, number>; exp?: number };

export class FakeUpstash {
  private data = new Map<string, Entry>();
  private dropCommand: string | null = null;

  /** 执行下一条该命令，但让客户端收不到响应 */
  dropNextResponseTo(command: string): void {
    this.dropCommand = command;
  }

  fetch = async (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const body = JSON.parse(String(init?.body)) as unknown[];
    const pipeline = /\/(pipeline|multi-exec)$/.test(String(url));
    const commands = (pipeline ? body : [body]) as unknown[][];
    const results = commands.map((c) => ({ result: this.run(c.map(String)) }));
    if (this.dropCommand && commands.some((c) => String(c[0]).toLowerCase() === this.dropCommand)) {
      this.dropCommand = null;
      throw new TypeError('fetch failed');
    }
    const base64 = new Headers(init?.headers).get('Upstash-Encoding') === 'base64';
    const encode = (v: unknown): unknown => {
      if (typeof v === 'string') return base64 && v !== 'OK' ? Buffer.from(v).toString('base64') : v;
      return Array.isArray(v) ? v.map(encode) : v;
    };
    const out = results.map((r) => ({ result: encode(r.result) }));
    return Response.json(pipeline ? out : out[0]);
  };

  private entry(key: string): Entry | undefined {
    const e = this.data.get(key);
    if (e?.exp != null && e.exp <= Date.now()) {
      this.data.delete(key);
      return undefined;
    }
    return e;
  }

  private collection<T extends string[] | Map<string, number>>(key: string, empty: T): T {
    const e = this.entry(key) ?? { value: empty };
    this.data.set(key, e);
    return e.value as T;
  }

  private run([name, key, ...args]: string[]): unknown {
    const inRange = (score: number, min: string, max: string) =>
      score >= (min === '-inf' ? -Infinity : Number(min)) && score <= (max === '+inf' ? Infinity : Number(max));
    switch (name.toLowerCase()) {
      case 'get':
        return this.entry(key)?.value ?? null;
      case 'set': {
        const opts = args.slice(1).map((a) => a.toLowerCase());
        if (opts.includes('nx') && this.entry(key)) return null;
        const ex = opts.indexOf('ex');
        this.data.set(key, { value: args[0], exp: ex >= 0 ? Date.now() + Number(opts[ex + 1]) * 1000 : undefined });
        return 'OK';
      }
      case 'incr': {
        const next = Number(this.entry(key)?.value ?? 0) + 1;
        this.data.set(key, { value: String(next), exp: this.entry(key)?.exp });
        return next;
      }
      case 'expire': {
        const e = this.entry(key);
        if (!e) return 0;
        e.exp = Date.now() + Number(args[0]) * 1000;
        return 1;
      }
      case 'del':
        return this.data.delete(key) ? 1 : 0;
      case 'rpush':
        return this.collection<string[]>(key, []).push(...args);
      case 'lpop':
        return this.collection<string[]>(key, []).shift() ?? null;
      case 'llen':
        return this.collection<string[]>(key, []).length;
      case 'lpush':
        return this.collection<string[]>(key, []).unshift(...[...args].reverse());
      case 'ltrim': {
        const list = this.collection<string[]>(key, []);
        const stop = Number(args[1]);
        const kept = list.slice(Number(args[0]), stop === -1 ? undefined : stop + 1);
        list.splice(0, list.length, ...kept);
        return 'OK';
      }
      case 'zadd':
        this.collection<Map<string, number>>(key, new Map()).set(args[1], Number(args[0]));
        return 1;
      case 'zrange':
        return [...this.collection<Map<string, number>>(key, new Map())]
          .filter(([, score]) => inRange(score, args[0], args[1]))
          .map(([member]) => member);
      case 'zrem':
        return this.collection<Map<string, number>>(key, new Map()).delete(args[0]) ? 1 : 0;
      case 'zcount':
        return [...this.collection<Map<string, number>>(key, new Map()).values()].filter((v) =>
          inRange(v, args[0], args[1]),
        ).length;
      default:
        throw new Error(`FakeUpstash: unsupported command ${name}`);
    }
  }
}
