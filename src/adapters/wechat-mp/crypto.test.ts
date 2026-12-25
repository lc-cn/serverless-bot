import { createDecipheriv, createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { wechatMpDecrypt } from './crypto';
import { buildWechatMpEncryptedPassiveXml } from './passive-reply';
import { parseWechatMpXml } from './xml';

const AES_KEY = 'abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG';

describe('公众号加密回复', () => {
  it('不论多长，都按微信规定补位到 32 字节的倍数', () => {
    const key = Buffer.from(`${AES_KEY}=`, 'base64');
    for (let length = 1; length <= 64; length++) {
      const plain = 'x'.repeat(length);
      const outer = parseWechatMpXml(buildWechatMpEncryptedPassiveXml(plain, 'T', AES_KEY, 'wxapp'));
      const decipher = createDecipheriv('aes-256-cbc', key, key.subarray(0, 16)).setAutoPadding(false);
      const padded = Buffer.concat([decipher.update(outer.Encrypt, 'base64'), decipher.final()]);
      const pad = padded[padded.length - 1];
      expect(padded.length % 32).toBe(0);
      // 16 字节随机数 + 4 字节长度 + 正文 + AppID，剩下的全是补位
      expect(pad).toBe(padded.length - (16 + 4 + length + 'wxapp'.length));
      expect([...padded.subarray(-pad)].every((b) => b === pad)).toBe(true);
      expect(wechatMpDecrypt(outer.Encrypt, AES_KEY, 'wxapp')).toBe(plain);
      const signed = ['T', outer.TimeStamp, outer.Nonce, outer.Encrypt].sort().join('');
      expect(outer.MsgSignature).toBe(createHash('sha1').update(signed).digest('hex'));
    }
  });
});
