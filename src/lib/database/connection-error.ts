const CODES =
  /^(ECONNRESET|ECONNREFUSED|ECONNABORTED|EPIPE|ETIMEDOUT|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|ERR_STREAM_PREMATURE_CLOSE|UND_ERR_\w+|HRANA_WEBSOCKET_ERROR|HRANA_CLOSED_ERROR|SERVER_ERROR)$/;

/** 没连上或中途断开，不是语句本身的问题 */
export function isConnectionError(error: unknown): boolean {
  for (let e = error, depth = 0; e instanceof Error && depth < 5; e = e.cause, depth++) {
    if (CODES.test(String((e as { code?: unknown }).code ?? ''))) return true;
    if (e instanceof TypeError && /^(fetch failed|terminated)$/.test(e.message)) return true;
  }
  return false;
}
