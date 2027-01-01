/**
 * 查到时间的网站，有新内容时交给 enqueueNotice。每分钟调用一次，到 deadline 就停，剩下的下一分钟接着查。返回排上了几条，有的话马上发。
 * 机器人停着（whyInactive）的不查，并清掉 seen_json，恢复后重新记一遍。
 */
export async function pollDueFeeds(_deadline: number): Promise<number> {
  return 0;
}
