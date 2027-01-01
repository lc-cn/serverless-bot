/** 证件号、银行卡号和密码：不存，也不发给 AI */

const WEIGHTS = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2];
const isIdCard = (id: string) => '10X98765432'[[...id.slice(0, 17)].reduce((sum, d, i) => sum + Number(d) * WEIGHTS[i], 0) % 11] === id[17].toUpperCase();

function isBankCard(digits: string): boolean {
  if (/^(\d)\1+$/.test(digits)) return false;
  const sum = [...digits].reverse().reduce((n, d, i) => {
    const x = Number(d) * (i % 2 ? 2 : 1);
    return n + (x > 9 ? x - 9 : x);
  }, 0);
  return sum % 10 === 0;
}

/** 卡号常常四位一组写；前后紧挨着数字的是更长的编号 */
const NUMBERS = /(?<!\d)\d(?:[ -]?\d){14,18}(?:[ -]?[\dXx])?(?![\dA-Za-z])/g;
/** 说出了密码是什么的。“密码忘了”“改一下密码”不算，取件码、验证码也不算 */
const PASSWORD = /(?:密码|口令|支付密码|passw(?:or)?d|passcode|\bpin\b)\s*(?:是|为|[:：=]|\bis\b)\s*(?!什么|多少|啥|谁|哪|不|忘|what\b|not\b)\S{3,}/i;

export type Secret = 'idCard' | 'bankCard' | 'password';

export function findSecret(text: string): Secret | null {
  const plain = text.normalize('NFKC');
  for (const [found] of plain.matchAll(NUMBERS)) {
    const id = found.replace(/[ -]/g, '');
    if (/^\d{6}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:[0-2]\d|3[01])\d{3}[\dXx]$/.test(id) && isIdCard(id)) return 'idCard';
    // 银联 62 开头，Visa 4，万事达 5 或 2。订单号碰巧对得上的很多，所以还看开头
    if (/^(?:62\d{14,17}|4\d{15}|5[1-5]\d{14}|2[2-7]\d{14}|3[47]\d{13})$/.test(id) && isBankCard(id)) return 'bankCard';
  }
  return PASSWORD.test(plain) ? 'password' : null;
}
