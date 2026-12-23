import { defineCloudflareConfig } from '@opennextjs/cloudflare';

// 没有页面使用 ISR 或 fetch 缓存，不需要 R2 / KV 增量缓存
export default defineCloudflareConfig();
