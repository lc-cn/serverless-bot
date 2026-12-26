/** 边查边发的表格文件。第一段先取出来，数据库连不上时能返回错误，而不是下载到一个坏文件 */
export async function csvResponse(parts: AsyncGenerator<string>, filename: string): Promise<Response> {
  const encoder = new TextEncoder();
  let head: string | undefined = (await parts.next()).value as string;
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (head !== undefined) {
        controller.enqueue(encoder.encode(head));
        head = undefined;
        return;
      }
      const { value, done } = await parts.next();
      if (done) controller.close();
      else controller.enqueue(encoder.encode(value));
    },
    async cancel() {
      await parts.return(undefined);
    },
  });
  return new Response(body, {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${filename}"`,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}
