// Next.js calls register() once per server process at start-up.
// Node runtime only: run migrations + seed (B03), then start the Outbox dispatcher (lib/dispatcher.ts).
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;
  if (process.env.NEXT_PHASE === 'phase-production-build') return; // never touch the DB during `next build`
  const g = globalThis as unknown as { __shopsnapBoot?: Promise<void> };
  g.__shopsnapBoot ??= boot();
  await g.__shopsnapBoot;
}

async function boot(): Promise<void> {
  const { migrate } = await import('./lib/db');
  const { seed } = await import('./db/seed');
  const { startDispatcher } = await import('./lib/dispatcher');

  // db is "healthy" before web starts (compose), but retry briefly in case it is still warming up.
  for (let i = 1; ; i++) {
    try {
      const files = await migrate();
      const created = await seed();
      console.info(`[boot] migrations ${files.join(', ')} · seeded ${created} account(s)`);
      break;
    } catch (e) {
      if (i >= 30) {
        console.error('[boot] migration/seed failed, starting the dispatcher anyway', e);
        break;
      }
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
  startDispatcher();
}
