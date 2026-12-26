/** 只写了 example.com/a 时补上 https://；写了别的开头或根本不像网址的不动 */
export const withHttps = (address: string): string => (/^[a-z\d-]+(?:\.[a-z\d-]+)+(?:[:/?#]|$)/i.test(address.trim()) ? `https://${address.trim()}` : address);
