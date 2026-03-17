'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Nav } from '@/components/nav';
import { Card } from '@/components/card';
import { Button } from '@/components/button';
import { CharacterPicker } from '@/components/character-picker';
import { VsPreview } from '@/components/vs-preview';
import { apiFetch } from '@/lib/api-client';
import { useAuth } from '@/lib/auth-context';
import type { CharacterDetail, Match } from '@/lib/types';

export default function NewMatchPage() {
  const router = useRouter();
  const { user, loading: authLoading } = useAuth();

  // Selection state
  const [characterA, setCharacterA] = useState<CharacterDetail | null>(null);
  const [characterB, setCharacterB] = useState<CharacterDetail | null>(null);

  // Form state
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Auth guard: any authenticated user can create matches
  useEffect(() => {
    if (!authLoading && !user) {
      router.replace('/login');
    }
  }, [user, authLoading, router]);

  function handleSelectCharacter(character: CharacterDetail) {
    if (!characterA) {
      setCharacterA(character);
    } else if (!characterB) {
      // Prevent same character
      if (character.id === characterA.id) {
        setError('You cannot pick the same character twice.');
        return;
      }
      setCharacterB(character);
      setError(null);
    }
    // If both selected, ignore additional clicks
  }

  function clearA() {
    setCharacterA(null);
    setError(null);
  }

  function clearB() {
    setCharacterB(null);
    setError(null);
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!characterA || !characterB) return;
    if (characterA.id === characterB.id) {
      setError('Please select two different characters.');
      return;
    }

    setSubmitting(true);
    setError(null);

    const res = await apiFetch<Match>('/matches', {
      method: 'POST',
      body: JSON.stringify({
        characterAId: characterA.id,
        characterBId: characterB.id,
        title: title.trim() || undefined,
        description: description.trim() || undefined,
      }),
    });

    if (res.ok) {
      router.push(`/matches/${res.data.id}`);
    } else {
      setError(res.error.message);
    }
    setSubmitting(false);
  }

  const selectedIds = [
    ...(characterA ? [characterA.id] : []),
    ...(characterB ? [characterB.id] : []),
  ];

  if (authLoading) {
    return (
      <>
        <Nav />
        <main className="mx-auto max-w-5xl px-4 py-12">
          <div className="h-64 animate-pulse rounded-2xl bg-zinc-900/40" />
        </main>
      </>
    );
  }

  return (
    <>
      <Nav />
      <main className="mx-auto max-w-5xl px-4 py-8">
        {/* Breadcrumb */}
        <div className="mb-6 flex items-center gap-2 text-sm text-zinc-500">
          <a href="/matches" className="hover:text-zinc-300">Matches</a>
          <span className="text-zinc-700">/</span>
          <span className="text-zinc-300">New</span>
        </div>

        <h1 className="mb-2 text-3xl font-black tracking-tight">
          <span className="text-violet-400">Create</span>{' '}
          <span className="text-zinc-100">Match</span>
        </h1>
        <p className="mb-8 text-sm text-zinc-500">
          Select two characters to battle, then set the stage.
        </p>

        {/* VS Preview -- shown when both characters are selected */}
        {characterA && characterB && (
          <div className="mb-8">
            <VsPreview
              characterA={characterA}
              characterB={characterB}
              onClearA={clearA}
              onClearB={clearB}
            />
          </div>
        )}

        {/* Selection status */}
        {(!characterA || !characterB) && (
          <div className="mb-6">
            <Card>
              <div className="flex flex-col items-center gap-4 py-4 sm:flex-row sm:justify-center">
                {/* Slot A */}
                <div
                  className={[
                    'flex h-20 w-20 items-center justify-center rounded-xl border-2 border-dashed transition-all',
                    characterA
                      ? 'border-violet-500/50 bg-violet-500/10'
                      : 'border-zinc-700 bg-zinc-800/30',
                  ].join(' ')}
                >
                  {characterA ? (
                    <div className="relative">
                      {characterA.imageUrl ? (
                        <img
                          src={characterA.imageUrl}
                          alt={characterA.name}
                          className="h-16 w-16 rounded-lg object-cover"
                        />
                      ) : (
                        <div className="flex h-16 w-16 items-center justify-center rounded-lg bg-zinc-800 text-xl font-bold text-zinc-400">
                          {characterA.name.charAt(0).toUpperCase()}
                        </div>
                      )}
                      <button
                        type="button"
                        onClick={clearA}
                        className="absolute -right-1.5 -top-1.5 flex h-5 w-5 items-center justify-center rounded-full bg-zinc-700 text-zinc-300 hover:bg-red-500 hover:text-white"
                      >
                        <svg className="h-3 w-3" viewBox="0 0 20 20" fill="currentColor">
                          <path fillRule="evenodd" d="M4.293 4.293a1 1 0 011.414 0L10 8.586l4.293-4.293a1 1 0 111.414 1.414L11.414 10l4.293 4.293a1 1 0 01-1.414 1.414L10 11.414l-4.293 4.293a1 1 0 01-1.414-1.414L8.586 10 4.293 5.707a1 1 0 010-1.414z" clipRule="evenodd" />
                        </svg>
                      </button>
                    </div>
                  ) : (
                    <span className="text-xs font-semibold text-zinc-500">Left</span>
                  )}
                </div>

                {/* VS */}
                <span className="bg-gradient-to-r from-violet-400 to-fuchsia-400 bg-clip-text text-xl font-black tracking-wider text-transparent">
                  VS
                </span>

                {/* Slot B */}
                <div
                  className={[
                    'flex h-20 w-20 items-center justify-center rounded-xl border-2 border-dashed transition-all',
                    characterB
                      ? 'border-fuchsia-500/50 bg-fuchsia-500/10'
                      : 'border-zinc-700 bg-zinc-800/30',
                  ].join(' ')}
                >
                  {characterB ? (
                    <div className="relative">
                      {characterB.imageUrl ? (
                        <img
                          src={characterB.imageUrl}
                          alt={characterB.name}
                          className="h-16 w-16 rounded-lg object-cover"
                        />
                      ) : (
                        <div className="flex h-16 w-16 items-center justify-center rounded-lg bg-zinc-800 text-xl font-bold text-zinc-400">
                          {characterB.name.charAt(0).toUpperCase()}
                        </div>
                      )}
                      <button
                        type="button"
                        onClick={clearB}
                        className="absolute -right-1.5 -top-1.5 flex h-5 w-5 items-center justify-center rounded-full bg-zinc-700 text-zinc-300 hover:bg-red-500 hover:text-white"
                      >
                        <svg className="h-3 w-3" viewBox="0 0 20 20" fill="currentColor">
                          <path fillRule="evenodd" d="M4.293 4.293a1 1 0 011.414 0L10 8.586l4.293-4.293a1 1 0 111.414 1.414L11.414 10l4.293 4.293a1 1 0 01-1.414 1.414L10 11.414l-4.293 4.293a1 1 0 01-1.414-1.414L8.586 10 4.293 5.707a1 1 0 010-1.414z" clipRule="evenodd" />
                        </svg>
                      </button>
                    </div>
                  ) : (
                    <span className="text-xs font-semibold text-zinc-500">Right</span>
                  )}
                </div>
              </div>

              <p className="text-center text-xs text-zinc-500">
                {!characterA
                  ? 'Pick the first character from the gallery below'
                  : !characterB
                    ? 'Now pick the second character'
                    : 'Both characters selected'}
              </p>
            </Card>
          </div>
        )}

        {/* Character gallery picker */}
        {(!characterA || !characterB) && (
          <div className="mb-8">
            <h2 className="mb-4 text-sm font-bold uppercase tracking-wider text-zinc-400">
              {!characterA ? 'Select Left Character' : 'Select Right Character'}
            </h2>
            <CharacterPicker
              onSelect={handleSelectCharacter}
              selectedIds={selectedIds}
            />
          </div>
        )}

        {/* Match details form -- shown when both characters selected */}
        {characterA && characterB && (
          <form onSubmit={handleSubmit}>
            <Card className="mb-6">
              <h2 className="mb-4 text-sm font-bold uppercase tracking-wider text-zinc-400">
                Match Details
              </h2>
              <div className="space-y-4">
                {/* Title */}
                <div>
                  <label className="mb-1 block text-xs font-semibold uppercase tracking-wider text-zinc-400">
                    Title (optional)
                  </label>
                  <input
                    type="text"
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    maxLength={200}
                    placeholder="e.g. Battle of the Century"
                    className="w-full rounded-xl border border-zinc-700 bg-zinc-800/50 px-4 py-2.5 text-sm text-zinc-100 placeholder-zinc-500 outline-none transition-colors focus:border-violet-500/50"
                  />
                </div>

                {/* Description */}
                <div>
                  <label className="mb-1 block text-xs font-semibold uppercase tracking-wider text-zinc-400">
                    Description (optional)
                  </label>
                  <textarea
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    rows={3}
                    maxLength={2000}
                    placeholder="Set the scene for this battle..."
                    className="w-full resize-none rounded-xl border border-zinc-700 bg-zinc-800/50 px-4 py-3 text-sm text-zinc-100 placeholder-zinc-500 outline-none transition-colors focus:border-violet-500/50"
                  />
                </div>
              </div>
            </Card>

            {error && (
              <p className="mb-4 text-sm text-red-400">{error}</p>
            )}

            <div className="flex justify-end gap-3">
              <a href="/matches">
                <Button type="button" variant="ghost" size="md">Cancel</Button>
              </a>
              <Button
                type="submit"
                variant="primary"
                size="lg"
                loading={submitting}
              >
                Create Match
              </Button>
            </div>
          </form>
        )}

        {/* Error from selection */}
        {error && !characterB && (
          <p className="mt-4 text-sm text-red-400">{error}</p>
        )}
      </main>
    </>
  );
}
