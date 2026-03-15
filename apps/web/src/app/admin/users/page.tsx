'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { ApprovalDialog } from '@/components/approval-dialog';
import { Button } from '@/components/button';
import { Pagination } from '@/components/pagination';
import { apiFetch } from '@/lib/api-client';
import { useAuth } from '@/lib/auth-context';
import type {
  ChangeApproval,
  UserAdmin,
  UserRole,
  UserStatus,
} from '@/lib/types';

// ── Constants ─────────────────────────────────────────────────────

const ROLE_OPTIONS: { value: UserRole | 'all'; label: string }[] = [
  { value: 'all', label: 'All Roles' },
  { value: 'USER', label: 'User' },
  { value: 'CREATOR', label: 'Creator' },
  { value: 'MODERATOR', label: 'Moderator' },
  { value: 'ADMIN', label: 'Admin' },
];

const STATUS_OPTIONS: { value: UserStatus | 'all'; label: string }[] = [
  { value: 'all', label: 'All Statuses' },
  { value: 'active', label: 'Active' },
  { value: 'suspended', label: 'Suspended' },
  { value: 'deleted', label: 'Deleted' },
];

const roleBadge: Record<UserRole, string> = {
  ADMIN: 'bg-red-500/20 text-red-400',
  MODERATOR: 'bg-amber-500/20 text-amber-400',
  CREATOR: 'bg-violet-500/20 text-violet-400',
  USER: 'bg-zinc-600/20 text-zinc-400',
};

const statusBadge: Record<UserStatus, string> = {
  active: 'bg-emerald-500/20 text-emerald-400',
  suspended: 'bg-red-500/20 text-red-400',
  deleted: 'bg-zinc-600/20 text-zinc-400',
};

// ── Component ─────────────────────────────────────────────────────

export default function UsersPage() {
  const { user: currentUser } = useAuth();

  const [users, setUsers] = useState<UserAdmin[]>([]);
  const [nextCursor, setNextCursor] = useState<string | undefined>();
  const [loading, setLoading] = useState(true);

  const [search, setSearch] = useState('');
  const [roleFilter, setRoleFilter] = useState<UserRole | 'all'>('all');
  const [statusFilter, setStatusFilter] = useState<UserStatus | 'all'>('all');

  // Action states
  const [actionUserId, setActionUserId] = useState<string | null>(null);
  const [actionMenuOpen, setActionMenuOpen] = useState<string | null>(null);
  const [actionLoading, setActionLoading] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  // Approval dialog for delete
  const [pendingApproval, setPendingApproval] = useState<ChangeApproval | null>(null);

  // Search debounce
  const searchTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const fetchUsers = useCallback(
    async (cursor?: string, reset = false) => {
      setLoading(true);
      const params = new URLSearchParams();
      if (cursor) params.set('cursor', cursor);
      params.set('limit', '20');
      if (search.trim()) params.set('q', search.trim());
      if (roleFilter !== 'all') params.set('role', roleFilter);
      if (statusFilter !== 'all') params.set('status', statusFilter);

      const res = await apiFetch<UserAdmin[]>(`/admin/users?${params.toString()}`);
      if (res.ok) {
        setUsers((prev) => (reset ? res.data : [...prev, ...res.data]));
        setNextCursor(res.meta?.nextCursor);
      }
      setLoading(false);
    },
    [search, roleFilter, statusFilter],
  );

  // Re-fetch when filters change
  useEffect(() => {
    if (currentUser?.role === 'ADMIN') {
      fetchUsers(undefined, true);
    }
  }, [fetchUsers, currentUser]);

  // Debounce search input
  function handleSearchChange(value: string) {
    setSearch(value);
    if (searchTimeoutRef.current) {
      clearTimeout(searchTimeoutRef.current);
    }
    searchTimeoutRef.current = setTimeout(() => {
      // fetchUsers will trigger via the dependency on `search`
    }, 300);
  }

  // ── User actions ──────────────────────────────────────────────

  async function handleChangeRole(userId: string, newRole: UserRole) {
    setActionLoading(true);
    setActionError(null);
    setActionUserId(userId);

    const res = await apiFetch<UserAdmin>(`/admin/users/${userId}/role`, {
      method: 'PATCH',
      headers: { 'X-Confirm-Action': 'true' },
      body: JSON.stringify({ role: newRole }),
    });

    if (res.ok) {
      setUsers((prev) =>
        prev.map((u) => (u.id === userId ? { ...u, role: newRole } : u)),
      );
    } else {
      setActionError(res.error.message);
    }
    setActionLoading(false);
    setActionUserId(null);
    setActionMenuOpen(null);
  }

  async function handleChangeStatus(userId: string, newStatus: UserStatus) {
    setActionLoading(true);
    setActionError(null);
    setActionUserId(userId);

    const res = await apiFetch<UserAdmin>(`/admin/users/${userId}/status`, {
      method: 'PATCH',
      headers: { 'X-Confirm-Action': 'true' },
      body: JSON.stringify({ status: newStatus }),
    });

    if (res.ok) {
      setUsers((prev) =>
        prev.map((u) => (u.id === userId ? { ...u, status: newStatus } : u)),
      );
    } else {
      setActionError(res.error.message);
    }
    setActionLoading(false);
    setActionUserId(null);
    setActionMenuOpen(null);
  }

  async function handleDeleteUser(userId: string) {
    setActionLoading(true);
    setActionError(null);
    setActionUserId(userId);

    const res = await apiFetch<ChangeApproval>(`/admin/users/${userId}`, {
      method: 'DELETE',
      headers: { 'X-Confirm-Action': 'true' },
    });

    if (res.ok) {
      // Destructive action requires dual-control approval
      setPendingApproval(res.data);
    } else {
      setActionError(res.error.message);
    }
    setActionLoading(false);
    setActionUserId(null);
    setActionMenuOpen(null);
  }

  function handleApprovalComplete() {
    setPendingApproval(null);
    fetchUsers(undefined, true);
  }

  // ── Render ────────────────────────────────────────────────────

  return (
    <div>
      <h1 className="mb-6 text-xl font-black text-zinc-100">User Management</h1>

      {/* Search + filters */}
      <div className="mb-6 space-y-3">
        {/* Search */}
        <div>
          <input
            type="text"
            value={search}
            onChange={(e) => handleSearchChange(e.target.value)}
            placeholder="Search by email or display name..."
            className="w-full rounded-xl border border-zinc-700 bg-zinc-800/50 px-4 py-2.5 text-sm text-zinc-100 placeholder-zinc-500 outline-none transition-colors focus:border-violet-500/50 sm:max-w-md"
          />
        </div>

        {/* Chips */}
        <div className="flex flex-wrap gap-4">
          <div>
            <span className="mr-2 text-[10px] font-bold uppercase tracking-wider text-zinc-500">
              Role
            </span>
            <div className="mt-1 flex flex-wrap gap-1.5">
              {ROLE_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => setRoleFilter(opt.value)}
                  className={[
                    'rounded-lg px-2.5 py-1 text-xs font-medium transition-colors',
                    roleFilter === opt.value
                      ? 'bg-violet-600 text-white'
                      : 'bg-zinc-800 text-zinc-400 hover:bg-zinc-700 hover:text-zinc-200',
                  ].join(' ')}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div>
            <span className="mr-2 text-[10px] font-bold uppercase tracking-wider text-zinc-500">
              Status
            </span>
            <div className="mt-1 flex flex-wrap gap-1.5">
              {STATUS_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => setStatusFilter(opt.value)}
                  className={[
                    'rounded-lg px-2.5 py-1 text-xs font-medium transition-colors',
                    statusFilter === opt.value
                      ? 'bg-violet-600 text-white'
                      : 'bg-zinc-800 text-zinc-400 hover:bg-zinc-700 hover:text-zinc-200',
                  ].join(' ')}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>

      {/* Action error */}
      {actionError && (
        <div className="mb-4 rounded-xl border border-red-500/20 bg-red-500/5 px-4 py-3">
          <p className="text-sm text-red-400">{actionError}</p>
        </div>
      )}

      {/* Table */}
      <div className="overflow-x-auto rounded-xl border border-zinc-800">
        <table className="w-full text-left text-sm">
          <thead>
            <tr className="border-b border-zinc-800 bg-zinc-900/60">
              <th className="px-4 py-3 text-xs font-semibold uppercase tracking-wider text-zinc-500">
                User
              </th>
              <th className="px-4 py-3 text-xs font-semibold uppercase tracking-wider text-zinc-500">
                Role
              </th>
              <th className="px-4 py-3 text-xs font-semibold uppercase tracking-wider text-zinc-500">
                Status
              </th>
              <th className="px-4 py-3 text-xs font-semibold uppercase tracking-wider text-zinc-500">
                Activity
              </th>
              <th className="px-4 py-3 text-xs font-semibold uppercase tracking-wider text-zinc-500">
                Joined
              </th>
              <th className="px-4 py-3" />
            </tr>
          </thead>
          <tbody className="divide-y divide-zinc-800/50">
            {users.map((u) => (
              <tr
                key={u.id}
                className="transition-colors hover:bg-zinc-900/40"
              >
                <td className="px-4 py-3">
                  <div className="flex items-center gap-2.5">
                    <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-zinc-800 text-xs font-bold text-zinc-400">
                      {u.displayName.charAt(0).toUpperCase()}
                    </div>
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium text-zinc-200">
                        {u.displayName}
                      </p>
                      <p className="truncate text-xs text-zinc-500">{u.email}</p>
                    </div>
                  </div>
                </td>
                <td className="px-4 py-3">
                  <span
                    className={`inline-block rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${roleBadge[u.role]}`}
                  >
                    {u.role}
                  </span>
                </td>
                <td className="px-4 py-3">
                  <span
                    className={`inline-block rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${statusBadge[u.status]}`}
                  >
                    {u.status}
                  </span>
                </td>
                <td className="px-4 py-3">
                  <div className="flex gap-3 text-xs text-zinc-500">
                    <span>{u.characterCount} chars</span>
                    <span>{u.matchCount} matches</span>
                  </div>
                </td>
                <td className="px-4 py-3 text-xs text-zinc-500">
                  {new Date(u.createdAt).toLocaleDateString()}
                </td>
                <td className="px-4 py-3 text-right">
                  <div className="relative">
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() =>
                        setActionMenuOpen(
                          actionMenuOpen === u.id ? null : u.id,
                        )
                      }
                      loading={actionLoading && actionUserId === u.id}
                    >
                      Actions
                    </Button>

                    {/* Action dropdown */}
                    {actionMenuOpen === u.id && (
                      <div className="absolute right-0 z-10 mt-1 w-52 rounded-xl border border-zinc-800 bg-zinc-900 py-1 shadow-xl">
                        {/* Role changes */}
                        <div className="px-3 py-1.5">
                          <p className="text-[10px] font-bold uppercase tracking-wider text-zinc-500">
                            Change Role
                          </p>
                        </div>
                        {(['USER', 'CREATOR', 'MODERATOR', 'ADMIN'] as UserRole[])
                          .filter((r) => r !== u.role)
                          .map((r) => (
                            <button
                              key={r}
                              type="button"
                              onClick={() => handleChangeRole(u.id, r)}
                              className="block w-full px-3 py-1.5 text-left text-sm text-zinc-300 transition-colors hover:bg-zinc-800 hover:text-zinc-100"
                            >
                              Set to {r}
                            </button>
                          ))}

                        <div className="my-1 border-t border-zinc-800" />

                        {/* Status changes */}
                        <div className="px-3 py-1.5">
                          <p className="text-[10px] font-bold uppercase tracking-wider text-zinc-500">
                            Change Status
                          </p>
                        </div>
                        {u.status !== 'active' && (
                          <button
                            type="button"
                            onClick={() => handleChangeStatus(u.id, 'active')}
                            className="block w-full px-3 py-1.5 text-left text-sm text-emerald-400 transition-colors hover:bg-zinc-800"
                          >
                            Activate
                          </button>
                        )}
                        {u.status !== 'suspended' && (
                          <button
                            type="button"
                            onClick={() => handleChangeStatus(u.id, 'suspended')}
                            className="block w-full px-3 py-1.5 text-left text-sm text-amber-400 transition-colors hover:bg-zinc-800"
                          >
                            Suspend
                          </button>
                        )}

                        <div className="my-1 border-t border-zinc-800" />

                        {/* Delete */}
                        <button
                          type="button"
                          onClick={() => handleDeleteUser(u.id)}
                          className="block w-full px-3 py-1.5 text-left text-sm text-red-400 transition-colors hover:bg-zinc-800"
                        >
                          Delete User (requires approval)
                        </button>
                      </div>
                    )}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>

        {/* Empty state */}
        {!loading && users.length === 0 && (
          <div className="py-16 text-center">
            <p className="text-sm text-zinc-500">
              {search.trim()
                ? 'No users found matching your search.'
                : 'No users match the current filters.'}
            </p>
          </div>
        )}

        {/* Loading skeleton */}
        {loading && users.length === 0 && (
          <div className="space-y-0">
            {Array.from({ length: 5 }).map((_, i) => (
              <div
                key={i}
                className="flex items-center gap-4 border-b border-zinc-800/50 px-4 py-3"
              >
                <div className="h-8 w-8 animate-pulse rounded-full bg-zinc-800" />
                <div className="h-4 w-32 animate-pulse rounded bg-zinc-800" />
                <div className="h-4 w-16 animate-pulse rounded bg-zinc-800" />
                <div className="h-4 w-16 animate-pulse rounded bg-zinc-800" />
                <div className="h-4 w-20 animate-pulse rounded bg-zinc-800" />
              </div>
            ))}
          </div>
        )}
      </div>

      <Pagination
        nextCursor={nextCursor}
        loading={loading}
        onLoadMore={(cursor) => fetchUsers(cursor)}
      />

      {/* Dual-control approval dialog */}
      {pendingApproval && (
        <ApprovalDialog
          approval={pendingApproval}
          onClose={() => setPendingApproval(null)}
          onApproved={handleApprovalComplete}
        />
      )}
    </div>
  );
}
