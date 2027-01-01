import qrcode from 'qrcode-generator';

/** 二维码图片，可以直接放进 img 的 src。网页和服务器都能用 */
export function qrImage(url: string): string {
  const code = qrcode(0, 'M');
  code.addData(url);
  code.make();
  return `data:image/svg+xml,${encodeURIComponent(code.createSvgTag({ cellSize: 4, margin: 8, scalable: true }))}`;
}
