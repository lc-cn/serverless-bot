export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const { validateEnvironmentOrWarn } = await import('@/lib/runtime/env-validation');
    validateEnvironmentOrWarn();
    if (process.env.LONG_RUNNING === '1') {
      const [{ syncQQSockets }, { syncDiscordSockets }] = await Promise.all([import('@/lib/bots/qq-socket'), import('@/lib/bots/discord-socket')]);
      void syncQQSockets();
      void syncDiscordSockets();
    }
  }
}
