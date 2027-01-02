export function createTicker(fn: () => Promise<void> | void, ms: number, opts: { immediate?: boolean; onError?: (e: unknown) => void } = {}) {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let running = false;
  const schedule = () => { if (!running) return; timer = setTimeout(async () => { await run(); }, ms); };
  async function run() { try { await fn(); } catch (e) { opts.onError?.(e); } finally { schedule(); } }
  return { start() { if (running) return; running = true; if (opts.immediate) void run(); else schedule(); },
           stop() { running = false; if (timer) clearTimeout(timer); timer = null; },
           isRunning: () => running };
}
