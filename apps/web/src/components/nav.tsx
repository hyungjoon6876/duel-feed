'use client';

import { useState } from 'react';
import { useAuth } from '@/lib/auth-context';
import { apiFetch } from '@/lib/api-client';

// ── Role badge colors ────────────────────────────────────────────

const roleBadge: Record<string, string> = {
  ADMIN: 'bg-red-500/20 text-red-400',
  MODERATOR: 'bg-amber-500/20 text-amber-400',
  CREATOR: 'bg-violet-500/20 text-violet-400',
  USER: 'bg-zinc-700/50 text-zinc-400',
};

// ── Nav links ────────────────────────────────────────────────────

const links = [
  { href: '/matches', label: 'Matches' },
  { href: '/characters', label: 'Characters' },
] as const;

// ── Component ────────────────────────────────────────────────────

export function Nav() {
  const { user, loading, logout } = useAuth();
  const [menuOpen, setMenuOpen] = useState(false);
  const [userMenuOpen, setUserMenuOpen] = useState(false);

  async function handleLogout() {
    await apiFetch('/auth/logout', { method: 'POST' });
    logout();
    window.location.href = '/login';
  }

  return (
    <nav className="sticky top-0 z-50 border-b border-zinc-800 bg-zinc-950/80 backdrop-blur-md">
      <div className="mx-auto flex h-14 max-w-5xl items-center justify-between px-4">
        {/* Logo */}
        <a href="/" className="flex items-center gap-1.5 text-lg font-black tracking-tight">
          <span className="text-violet-400">Duel</span>
          <span className="text-fuchsia-400">Feed</span>
        </a>

        {/* Desktop links */}
        <div className="hidden items-center gap-6 sm:flex">
          {links.map((l) => (
            <a
              key={l.href}
              href={l.href}
              className="text-sm text-zinc-400 transition-colors hover:text-zinc-100"
            >
              {l.label}
            </a>
          ))}

          {/* Auth section */}
          {loading ? (
            <div className="h-5 w-20 animate-pulse rounded bg-zinc-800" />
          ) : user ? (
            <div className="relative">
              <button
                type="button"
                onClick={() => setUserMenuOpen((o) => !o)}
                className="flex items-center gap-2 rounded-lg px-2 py-1 transition-colors hover:bg-zinc-800"
              >
                <span
                  className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${roleBadge[user.role] ?? roleBadge.USER}`}
                >
                  {user.role}
                </span>
                <span className="text-sm text-zinc-300">{user.displayName}</span>
                <svg className="h-4 w-4 text-zinc-500" viewBox="0 0 20 20" fill="currentColor">
                  <path fillRule="evenodd" d="M5.293 7.293a1 1 0 011.414 0L10 10.586l3.293-3.293a1 1 0 111.414 1.414l-4 4a1 1 0 01-1.414 0l-4-4a1 1 0 010-1.414z" clipRule="evenodd" />
                </svg>
              </button>

              {/* Dropdown */}
              {userMenuOpen && (
                <div className="absolute right-0 mt-1 w-44 rounded-xl border border-zinc-800 bg-zinc-900 py-1 shadow-xl">
                  <a
                    href="/me"
                    className="block px-4 py-2 text-sm text-zinc-300 transition-colors hover:bg-zinc-800 hover:text-zinc-100"
                  >
                    My Profile
                  </a>
                  <a
                    href="/me/characters"
                    className="block px-4 py-2 text-sm text-zinc-300 transition-colors hover:bg-zinc-800 hover:text-zinc-100"
                  >
                    My Characters
                  </a>
                  <a
                    href="/me/matches"
                    className="block px-4 py-2 text-sm text-zinc-300 transition-colors hover:bg-zinc-800 hover:text-zinc-100"
                  >
                    My Matches
                  </a>
                  {(user.role === 'ADMIN' || user.role === 'MODERATOR') && (
                    <>
                      <div className="my-1 border-t border-zinc-800" />
                      <a
                        href="/admin/characters"
                        className="block px-4 py-2 text-sm text-amber-400 transition-colors hover:bg-zinc-800 hover:text-amber-300"
                      >
                        Admin Panel
                      </a>
                    </>
                  )}
                  <div className="my-1 border-t border-zinc-800" />
                  <button
                    type="button"
                    onClick={handleLogout}
                    className="block w-full px-4 py-2 text-left text-sm text-red-400 transition-colors hover:bg-zinc-800"
                  >
                    Sign Out
                  </button>
                </div>
              )}
            </div>
          ) : (
            <a
              href="/login"
              className="rounded-lg bg-violet-600 px-4 py-1.5 text-sm font-semibold text-white transition-colors hover:bg-violet-500"
            >
              Sign In
            </a>
          )}
        </div>

        {/* Mobile hamburger */}
        <button
          type="button"
          className="flex h-9 w-9 items-center justify-center rounded-lg text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100 sm:hidden"
          onClick={() => setMenuOpen((o) => !o)}
          aria-label="Toggle menu"
        >
          {menuOpen ? (
            // X icon
            <svg className="h-5 w-5" viewBox="0 0 20 20" fill="currentColor">
              <path
                fillRule="evenodd"
                d="M4.293 4.293a1 1 0 011.414 0L10 8.586l4.293-4.293a1 1 0 111.414 1.414L11.414 10l4.293 4.293a1 1 0 01-1.414 1.414L10 11.414l-4.293 4.293a1 1 0 01-1.414-1.414L8.586 10 4.293 5.707a1 1 0 010-1.414z"
                clipRule="evenodd"
              />
            </svg>
          ) : (
            // Hamburger icon
            <svg className="h-5 w-5" viewBox="0 0 20 20" fill="currentColor">
              <path
                fillRule="evenodd"
                d="M3 5a1 1 0 011-1h12a1 1 0 110 2H4a1 1 0 01-1-1zm0 5a1 1 0 011-1h12a1 1 0 110 2H4a1 1 0 01-1-1zm0 5a1 1 0 011-1h12a1 1 0 110 2H4a1 1 0 01-1-1z"
                clipRule="evenodd"
              />
            </svg>
          )}
        </button>
      </div>

      {/* Mobile menu */}
      {menuOpen && (
        <div className="border-t border-zinc-800 px-4 pb-4 pt-2 sm:hidden">
          <div className="flex flex-col gap-2">
            {links.map((l) => (
              <a
                key={l.href}
                href={l.href}
                className="rounded-lg px-3 py-2 text-sm text-zinc-400 transition-colors hover:bg-zinc-800 hover:text-zinc-100"
              >
                {l.label}
              </a>
            ))}
            {!loading && !user && (
              <a
                href="/login"
                className="mt-1 rounded-lg bg-violet-600 px-3 py-2 text-center text-sm font-semibold text-white transition-colors hover:bg-violet-500"
              >
                Sign In
              </a>
            )}
            {!loading && user && (
              <>
                <div className="flex items-center gap-2 px-3 py-2">
                  <span
                    className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${roleBadge[user.role] ?? roleBadge.USER}`}
                  >
                    {user.role}
                  </span>
                  <span className="text-sm text-zinc-300">{user.displayName}</span>
                </div>
                <a
                  href="/me"
                  className="rounded-lg px-3 py-2 text-sm text-zinc-400 transition-colors hover:bg-zinc-800 hover:text-zinc-100"
                >
                  My Profile
                </a>
                <button
                  type="button"
                  onClick={handleLogout}
                  className="rounded-lg px-3 py-2 text-left text-sm text-red-400 transition-colors hover:bg-zinc-800"
                >
                  Sign Out
                </button>
              </>
            )}
          </div>
        </div>
      )}
    </nav>
  );
}
