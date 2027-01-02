export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const { validateEnvironmentOrWarn } = await import('@/lib/runtime/env-validation');
    validateEnvironmentOrWarn();
    if (process.env.LONG_RUNNING === '1') {
      const [{ syncQQSockets }, { syncDiscordSockets }, { syncClawPolls }, { stayReady }] = await Promise.all([
        import('@/lib/bots/qq-socket'),
        import('@/lib/bots/discord-socket'),
        import('@/lib/bots/claw-poll'),
        import('@/lib/runtime/stay-ready'),
      ]);
      void syncQQSockets();
      void syncDiscordSockets();
      void syncClawPolls();
      void stayReady();
    }
  }
}
