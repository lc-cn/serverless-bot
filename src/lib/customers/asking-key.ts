/** 正在问哪位客人的资料，存在 KV 里的键。“试一试”和真的聊天分开 */
export const askingKey = (botId: string, peerId: string, sandbox = false) => `bots:asking:${sandbox ? 'sandbox' : 'chat'}:${botId}:${peerId}`;
