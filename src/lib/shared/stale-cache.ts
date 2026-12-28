type State<T> = { saved: Map<string, { at: number; value: T }>; loading: Map<string, Promise<T>> };
/** 页面和接口分开打包，模块级变量会各有一份；放在全局，在一处 clear 才会处处生效 */
const states = ((globalThis as { __staleCaches?: Map<string, State<unknown>> }).__staleCaches ??= new Map());

/**
 * 每条消息都要读、又很少改的内容：过了 freshMs 但还没过 staleMs 的先用着，同时在后台更新，
 * 不让对方多等一次数据库。改了以后要调用 clear，本进程马上按新的来，其他进程最多晚用一次。
 */
export function staleCache<T>(name: string, load: (key: string) => Promise<T>, { freshMs, staleMs, max = 1_000 }: { freshMs: number; staleMs: number; max?: number }) {
  const now = (): State<T> => {
    if (!states.has(name)) states.set(name, { saved: new Map(), loading: new Map() });
    return states.get(name) as State<T>;
  };

  const refresh = (key: string): Promise<T> => {
    // clear 之后，之前开始的读取拿到的可能是旧内容，只写进已经换掉的那份
    const { saved, loading } = now();
    const running = loading.get(key);
    if (running) return running;
    const work = load(key)
      .then((value) => {
        if (saved.size >= max) saved.clear();
        saved.set(key, { at: Date.now(), value });
        return value;
      })
      .finally(() => loading.delete(key));
    loading.set(key, work);
    return work;
  };

  return {
    async get(key: string): Promise<T> {
      const old = now().saved.get(key);
      const age = old ? Date.now() - old.at : Infinity;
      if (old && age < freshMs) return old.value;
      const next = refresh(key);
      if (!old || age >= staleMs) return next;
      next.catch((e) => console.warn('[cache] 后台更新失败，先用原来的', e));
      return old.value;
    },
    clear(): void {
      states.delete(name);
    },
  };
}
