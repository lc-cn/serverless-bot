import { beforeEach, expect, it, vi } from 'vitest';
import { lookupCname } from './cname';

/** 每台解析服务器各自回答什么；system 是平时用的那台，会记住旧结果 */
const dns = vi.hoisted(() => ({ servers: {} as Record<string, Record<string, string[] | string>>, asked: [] as string[] }));
vi.mock('node:dns/promises', () => ({
  Resolver: class {
    server = 'system';
    setServers(list: string[]) {
      this.server = list[0];
    }
    async ask(type: string, name: string) {
      dns.asked.push(`${this.server} ${type} ${name}`);
      const answer = dns.servers[this.server]?.[`${type} ${name}`] ?? 'ENOTFOUND';
      if (typeof answer === 'string') throw Object.assign(new Error(answer), { code: answer });
      return answer;
    }
    resolveNs = (name: string) => this.ask('NS', name);
    resolve4 = (name: string) => this.ask('A', name);
    resolveCname = (name: string) => this.ask('CNAME', name);
  },
}));

const zone = { 'NS shop.com': ['ns.dns.com'], 'A ns.dns.com': ['8.8.4.4'] };
beforeEach(() => {
  dns.servers = {};
  dns.asked = [];
});

it('问域名自己的解析服务器，不受记住的旧结果影响', async () => {
  dns.servers = { system: { ...zone, 'CNAME chat.shop.com': 'ENODATA' }, '8.8.4.4': { 'CNAME chat.shop.com': ['ABC.c.Bot.test.'] } };
  expect(await lookupCname('chat.shop.com')).toEqual({ cname: 'abc.c.bot.test' });
  expect(dns.asked).not.toContain('system CNAME chat.shop.com');
});

it('分得清没有记录、只有地址和一时没查到', async () => {
  dns.servers = { system: zone, '8.8.4.4': {} };
  expect(await lookupCname('chat.shop.com')).toEqual({ cname: null, hasAddress: false });
  dns.servers['8.8.4.4'] = { 'CNAME chat.shop.com': 'ENODATA', 'A chat.shop.com': ['104.21.0.1'] };
  expect(await lookupCname('chat.shop.com')).toEqual({ cname: null, hasAddress: true });
  dns.servers = { system: { 'CNAME chat.shop.com': 'ETIMEOUT' } };
  expect(await lookupCname('chat.shop.com')).toBeNull();
});

it('外面的解析服务器问不通时用平时的；不去问内网地址', async () => {
  dns.servers = { system: { ...zone, 'CNAME chat.shop.com': ['x.c.bot.test'] }, '8.8.4.4': { 'CNAME chat.shop.com': 'ETIMEOUT' } };
  expect(await lookupCname('chat.shop.com')).toEqual({ cname: 'x.c.bot.test' });
  dns.asked = [];
  dns.servers.system = { ...dns.servers.system, 'A ns.dns.com': ['10.0.0.1'] };
  expect(await lookupCname('chat.shop.com')).toEqual({ cname: 'x.c.bot.test' });
  expect(dns.asked.some((line) => line.startsWith('10.'))).toBe(false);
});
