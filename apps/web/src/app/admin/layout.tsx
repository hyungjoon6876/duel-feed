'use client';

import { usePathname } from 'next/navigation';
import { Nav } from '@/components/nav';
import { RoleGuard } from '@/lib/role-guard';

// ── Sidebar links ─────────────────────────────────────────────────

const sidebarLinks = [
  { href: '/admin/characters', label: 'Characters', minRole: 'ADMIN' as const },
  { href: '/admin/reports', label: 'Reports', minRole: 'MODERATOR' as const },
  { href: '/admin/appeals', label: 'Appeals', minRole: 'ADMIN' as const },
  { href: '/admin/legal', label: 'Legal Requests', minRole: 'ADMIN' as const },
  { href: '/admin/users', label: 'Users', minRole: 'ADMIN' as const },
  { href: '/admin/approvals', label: 'Approvals', minRole: 'ADMIN' as const },
];

// ── SVG icons ─────────────────────────────────────────────────────

function CharactersIcon({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 20 20" fill="currentColor">
      <path fillRule="evenodd" d="M10 9a3 3 0 100-6 3 3 0 000 6zm-7 9a7 7 0 1114 0H3z" clipRule="evenodd" />
    </svg>
  );
}

function ReportsIcon({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 20 20" fill="currentColor">
      <path fillRule="evenodd" d="M3 6a3 3 0 013-3h10a1 1 0 01.8 1.6L14.25 8l2.55 3.4A1 1 0 0116 13H6a1 1 0 00-1 1v3a1 1 0 11-2 0V6z" clipRule="evenodd" />
    </svg>
  );
}

function AppealsIcon({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 20 20" fill="currentColor">
      <path fillRule="evenodd" d="M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-7-4a1 1 0 11-2 0 1 1 0 012 0zM9 9a1 1 0 000 2v3a1 1 0 001 1h1a1 1 0 100-2v-3a1 1 0 00-1-1H9z" clipRule="evenodd" />
    </svg>
  );
}

function LegalIcon({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 20 20" fill="currentColor">
      <path fillRule="evenodd" d="M10 2a1 1 0 011 1v1.323l3.954 1.582 1.599-.8a1 1 0 01.894 1.79l-1.233.616 1.738 4.346a1 1 0 01-.025.846A3.955 3.955 0 0114.6 14a3.955 3.955 0 01-3.327-1.297 1 1 0 01-.025-.846l1.738-4.346-.476-.238V14H11v2a1 1 0 11-2 0v-2H7.5V7.273l-.476.238 1.738 4.346a1 1 0 01-.025.846A3.955 3.955 0 015.4 14a3.955 3.955 0 01-3.327-1.297 1 1 0 01-.025-.846l1.738-4.346-1.233-.617a1 1 0 11.894-1.79l1.599.8L9 4.323V3a1 1 0 011-1z" clipRule="evenodd" />
    </svg>
  );
}

function UsersIcon({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 20 20" fill="currentColor">
      <path d="M9 6a3 3 0 11-6 0 3 3 0 016 0zM17 6a3 3 0 11-6 0 3 3 0 016 0zM12.93 17c.046-.327.07-.66.07-1a6.97 6.97 0 00-1.5-4.33A5 5 0 0119 16v1h-6.07zM6 11a5 5 0 015 5v1H1v-1a5 5 0 015-5z" />
    </svg>
  );
}

function ApprovalsIcon({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 20 20" fill="currentColor">
      <path fillRule="evenodd" d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z" clipRule="evenodd" />
    </svg>
  );
}

const iconMap: Record<string, React.ComponentType<{ className?: string }>> = {
  '/admin/characters': CharactersIcon,
  '/admin/reports': ReportsIcon,
  '/admin/appeals': AppealsIcon,
  '/admin/legal': LegalIcon,
  '/admin/users': UsersIcon,
  '/admin/approvals': ApprovalsIcon,
};

// ── Layout ────────────────────────────────────────────────────────

export default function AdminLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const pathname = usePathname();

  return (
    <>
      <Nav />
      <RoleGuard minRole="MODERATOR">
        {/* Mobile tabs (visible below lg) */}
        <div className="overflow-x-auto border-b border-zinc-800 bg-zinc-900 px-2 py-1.5 lg:hidden">
          <div className="flex gap-1">
            {sidebarLinks.map((link) => {
              const isActive =
                pathname === link.href || pathname.startsWith(link.href + '/');

              return (
                <a
                  key={link.href}
                  href={link.href}
                  className={[
                    'shrink-0 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors',
                    isActive
                      ? 'bg-violet-600/10 text-violet-400'
                      : 'text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200',
                  ].join(' ')}
                >
                  {link.label}
                </a>
              );
            })}
          </div>
        </div>

        {/* Desktop: sidebar + content */}
        <div className="flex min-h-[calc(100vh-3.5rem)]">
          {/* Sidebar (visible at lg+) */}
          <aside className="hidden w-56 shrink-0 border-r border-zinc-800 bg-zinc-900 lg:block">
            <div className="px-3 py-5">
              <h2 className="mb-4 px-3 text-[10px] font-bold uppercase tracking-widest text-zinc-500">
                Administration
              </h2>
              <nav className="space-y-0.5">
                {sidebarLinks.map((link) => {
                  const isActive =
                    pathname === link.href || pathname.startsWith(link.href + '/');
                  const Icon = iconMap[link.href];

                  return (
                    <a
                      key={link.href}
                      href={link.href}
                      className={[
                        'flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm font-medium transition-colors',
                        isActive
                          ? 'bg-violet-600/10 text-violet-400'
                          : 'text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200',
                      ].join(' ')}
                    >
                      {Icon && (
                        <Icon
                          className={[
                            'h-4 w-4 shrink-0',
                            isActive ? 'text-violet-400' : 'text-zinc-500',
                          ].join(' ')}
                        />
                      )}
                      {link.label}
                    </a>
                  );
                })}
              </nav>
            </div>
          </aside>

          {/* Main content */}
          <main className="flex-1 bg-zinc-950 px-4 py-6 sm:px-6 lg:px-8">
            <div className="mx-auto max-w-5xl">{children}</div>
          </main>
        </div>
      </RoleGuard>
    </>
  );
}
