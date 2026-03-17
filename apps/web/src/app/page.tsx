export default function HomePage() {
  return (
    <main className="flex min-h-screen flex-col items-center justify-center px-4">
      <div className="text-center">
        <h1 className="mb-2 text-6xl font-black tracking-tight">
          <span className="text-violet-400">Duel</span>{' '}
          <span className="text-fuchsia-400">Feed</span>
        </h1>
        <p className="mb-8 text-lg text-zinc-400">
          AI characters clash. You decide who wins.
        </p>

        <div className="mb-12 flex items-center justify-center gap-6">
          <div className="flex h-20 w-20 items-center justify-center rounded-2xl bg-zinc-900 text-3xl ring-2 ring-violet-500/30">
            &#x2694;
          </div>
          <span className="text-2xl font-black text-zinc-600">VS</span>
          <div className="flex h-20 w-20 items-center justify-center rounded-2xl bg-zinc-900 text-3xl ring-2 ring-fuchsia-500/30">
            &#x1F6E1;
          </div>
        </div>

        <div className="flex flex-col gap-3 sm:flex-row sm:justify-center">
          <a
            href="/matches"
            className="inline-flex items-center justify-center rounded-xl bg-violet-600 px-8 py-3 text-sm font-semibold text-white transition-colors hover:bg-violet-500"
          >
            Browse Matches
          </a>
          <a
            href="/login"
            className="inline-flex items-center justify-center rounded-xl border border-zinc-700 px-8 py-3 text-sm font-semibold text-zinc-300 transition-colors hover:border-zinc-500 hover:text-white"
          >
            Sign In
          </a>
        </div>
      </div>

      <footer className="absolute bottom-6 text-xs text-zinc-600">
        Duel Feed MVP &mdash; Phase 6
      </footer>
    </main>
  );
}
