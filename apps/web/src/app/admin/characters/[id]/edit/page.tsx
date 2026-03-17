'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { Card } from '@/components/card';
import { Button } from '@/components/button';
import { StatSlider } from '@/components/stat-slider';
import { StatRadar } from '@/components/stat-radar';
import { apiFetch } from '@/lib/api-client';
import type { CharacterDetail, CharacterStats } from '@/lib/types';

// ── Image upload helper ──────────────────────────────────────────

async function uploadImage(characterId: string, file: File) {
  const formData = new FormData();
  formData.append('image', file);
  const res = await fetch(`/api/v1/admin/characters/${characterId}/image`, {
    method: 'POST',
    body: formData,
    credentials: 'include',
  });
  return res.json();
}

// ── Component ────────────────────────────────────────────────────

export default function AdminEditCharacterPage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();

  // Loading state
  const [character, setCharacter] = useState<CharacterDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [fetchError, setFetchError] = useState<string | null>(null);

  // Form state
  const [name, setName] = useState('');
  const [tagline, setTagline] = useState('');
  const [summary, setSummary] = useState('');
  const [stats, setStats] = useState<CharacterStats>({
    power: 50, speed: 50, range: 50, durability: 50, precision: 50,
  });
  const [specialAbilities, setSpecialAbilities] = useState('');
  const [weaknesses, setWeaknesses] = useState('');
  const [visibility, setVisibility] = useState<'public' | 'unlisted' | 'private'>('public');
  const [isOriginalConfirmed, setIsOriginalConfirmed] = useState(true);
  const [traits, setTraits] = useState<{ key: string; value: string }[]>([]);

  // Image state
  const [imageFile, setImageFile] = useState<File | null>(null);
  const [imagePreview, setImagePreview] = useState<string | null>(null);
  const [currentImageUrl, setCurrentImageUrl] = useState<string | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Submission state
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // ── Fetch character ─────────────────────────────────────────────

  const fetchCharacter = useCallback(async () => {
    setLoading(true);
    const res = await apiFetch<CharacterDetail>(`/characters/${params.id}`);
    if (res.ok) {
      const c = res.data;
      setCharacter(c);
      setName(c.name);
      setTagline(c.tagline);
      setSummary(c.summary ?? '');
      if (c.stats) setStats(c.stats);
      setVisibility(c.visibility ?? 'public');
      setIsOriginalConfirmed(c.isOriginalConfirmed ?? false);
      setCurrentImageUrl(c.imageUrl);
      // Load traits from character if available
      // Traits may come as an object on the character detail
      const charAny = c as Record<string, unknown>;
      if (charAny.traits && typeof charAny.traits === 'object') {
        const traitObj = charAny.traits as Record<string, string>;
        setTraits(
          Object.entries(traitObj).map(([key, value]) => ({ key, value })),
        );
      }
      if (typeof charAny.specialAbilities === 'string') {
        setSpecialAbilities(charAny.specialAbilities);
      }
      if (typeof charAny.weaknesses === 'string') {
        setWeaknesses(charAny.weaknesses);
      }
    } else {
      setFetchError(res.error.message);
    }
    setLoading(false);
  }, [params.id]);

  useEffect(() => {
    fetchCharacter();
  }, [fetchCharacter]);

  // ── Stat handler ────────────────────────────────────────────────

  function updateStat(key: keyof CharacterStats, value: number) {
    setStats((prev) => ({ ...prev, [key]: value }));
  }

  // ── Trait handlers ──────────────────────────────────────────────

  function addTrait() {
    setTraits((prev) => [...prev, { key: '', value: '' }]);
  }

  function updateTrait(index: number, field: 'key' | 'value', val: string) {
    setTraits((prev) =>
      prev.map((t, i) => (i === index ? { ...t, [field]: val } : t)),
    );
  }

  function removeTrait(index: number) {
    setTraits((prev) => prev.filter((_, i) => i !== index));
  }

  // ── Image handlers ─────────────────────────────────────────────

  const handleImageSelect = useCallback((file: File) => {
    if (!file.type.startsWith('image/')) return;
    setImageFile(file);
    const reader = new FileReader();
    reader.onload = (e) => setImagePreview(e.target?.result as string);
    reader.readAsDataURL(file);
  }, []);

  function handleDrop(e: React.DragEvent) {
    e.preventDefault();
    setDragActive(false);
    const file = e.dataTransfer.files[0];
    if (file) handleImageSelect(file);
  }

  function handleDragOver(e: React.DragEvent) {
    e.preventDefault();
    setDragActive(true);
  }

  function handleDragLeave(e: React.DragEvent) {
    e.preventDefault();
    setDragActive(false);
  }

  function handleFileInput(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (file) handleImageSelect(file);
  }

  function clearImage() {
    setImageFile(null);
    setImagePreview(null);
    if (fileInputRef.current) fileInputRef.current.value = '';
  }

  // ── Submit ─────────────────────────────────────────────────────

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError(null);

    const traitsObj: Record<string, string> = {};
    for (const t of traits) {
      if (t.key.trim()) traitsObj[t.key.trim()] = t.value.trim();
    }

    const res = await apiFetch<CharacterDetail>(`/characters/${params.id}`, {
      method: 'PATCH',
      body: JSON.stringify({
        name: name.trim(),
        tagline: tagline.trim(),
        summary: summary.trim(),
        stats,
        specialAbilities: specialAbilities.trim() || undefined,
        weaknesses: weaknesses.trim() || undefined,
        visibility,
        isOriginalConfirmed,
        traits: Object.keys(traitsObj).length > 0 ? traitsObj : undefined,
      }),
    });

    if (!res.ok) {
      setError(res.error.message);
      setSubmitting(false);
      return;
    }

    // Upload new image if selected
    if (imageFile) {
      try {
        await uploadImage(params.id, imageFile);
      } catch {
        console.error('Image upload failed');
      }
    }

    router.push('/admin/characters');
    setSubmitting(false);
  }

  // ── Loading / error states ─────────────────────────────────────

  if (loading) {
    return (
      <div className="flex min-h-[40vh] items-center justify-center">
        <div className="h-8 w-8 animate-spin rounded-full border-2 border-violet-500 border-t-transparent" />
      </div>
    );
  }

  if (fetchError || !character) {
    return (
      <div className="py-16 text-center">
        <h1 className="text-2xl font-bold text-zinc-100">Character not found</h1>
        <p className="mt-2 text-zinc-500">{fetchError ?? 'Could not load character.'}</p>
        <a href="/admin/characters" className="mt-4 inline-block text-sm text-violet-400 hover:underline">
          Back to characters
        </a>
      </div>
    );
  }

  const displayImage = imagePreview ?? currentImageUrl;

  return (
    <div>
      {/* Breadcrumb */}
      <div className="mb-6 flex items-center gap-2 text-sm text-zinc-500">
        <a href="/admin/characters" className="hover:text-zinc-300">
          Characters
        </a>
        <span className="text-zinc-700">/</span>
        <span className="text-zinc-300">{character.name}</span>
        <span className="text-zinc-700">/</span>
        <span className="text-zinc-300">Edit</span>
      </div>

      <h1 className="mb-6 text-xl font-black text-zinc-100">
        Edit Character
      </h1>

      <form onSubmit={handleSubmit}>
        <div className="grid gap-6 lg:grid-cols-[1fr_320px]">
          {/* Left: Form fields */}
          <div className="space-y-6">
            {/* Basic info */}
            <Card>
              <h2 className="mb-4 text-sm font-bold uppercase tracking-wider text-zinc-400">
                Basic Information
              </h2>
              <div className="space-y-4">
                {/* Image upload */}
                <div>
                  <label className="mb-1 block text-xs font-semibold uppercase tracking-wider text-zinc-400">
                    Character Image
                  </label>
                  <div
                    onDrop={handleDrop}
                    onDragOver={handleDragOver}
                    onDragLeave={handleDragLeave}
                    onClick={() => fileInputRef.current?.click()}
                    className={[
                      'relative cursor-pointer rounded-xl border-2 border-dashed p-6 text-center transition-all',
                      dragActive
                        ? 'border-violet-500 bg-violet-500/10'
                        : 'border-zinc-700 hover:border-zinc-600 hover:bg-zinc-800/30',
                    ].join(' ')}
                  >
                    {displayImage ? (
                      <div className="flex flex-col items-center gap-3">
                        <img
                          src={displayImage}
                          alt="Preview"
                          className="h-32 w-32 rounded-xl object-cover ring-2 ring-violet-500/30"
                        />
                        <p className="text-xs text-zinc-400">
                          {imageFile ? 'New image selected' : 'Current image'}
                          {' - '}
                          <span className="text-violet-400">click to replace</span>
                        </p>
                        {imageFile && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              clearImage();
                            }}
                            className="text-xs text-red-400 hover:text-red-300"
                          >
                            Discard new image
                          </button>
                        )}
                      </div>
                    ) : (
                      <div className="flex flex-col items-center gap-2">
                        <svg className="h-8 w-8 text-zinc-500" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
                          <path strokeLinecap="round" strokeLinejoin="round" d="M2.25 15.75l5.159-5.159a2.25 2.25 0 013.182 0l5.159 5.159m-1.5-1.5l1.409-1.409a2.25 2.25 0 013.182 0l2.909 2.909M3 21h18a2.25 2.25 0 002.25-2.25V5.25A2.25 2.25 0 0021 3H3a2.25 2.25 0 00-2.25 2.25v13.5A2.25 2.25 0 003 21z" />
                        </svg>
                        <p className="text-sm text-zinc-400">
                          Drop image here or <span className="text-violet-400">click to browse</span>
                        </p>
                        <p className="text-xs text-zinc-600">PNG, JPG, WebP up to 5MB</p>
                      </div>
                    )}
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept="image/*"
                      onChange={handleFileInput}
                      className="hidden"
                    />
                  </div>
                </div>

                {/* Name */}
                <div>
                  <label className="mb-1 block text-xs font-semibold uppercase tracking-wider text-zinc-400">
                    Name * <span className="text-zinc-600">(2-60 chars)</span>
                  </label>
                  <input
                    type="text"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    required
                    minLength={2}
                    maxLength={60}
                    className="w-full rounded-xl border border-zinc-700 bg-zinc-800/50 px-4 py-2.5 text-sm text-zinc-100 outline-none transition-colors focus:border-violet-500/50"
                  />
                </div>

                {/* Summary */}
                <div>
                  <label className="mb-1 block text-xs font-semibold uppercase tracking-wider text-zinc-400">
                    Summary * <span className="text-zinc-600">(10-300 chars)</span>
                  </label>
                  <textarea
                    value={tagline}
                    onChange={(e) => setTagline(e.target.value)}
                    required
                    minLength={10}
                    maxLength={300}
                    rows={2}
                    className="w-full resize-none rounded-xl border border-zinc-700 bg-zinc-800/50 px-4 py-2.5 text-sm text-zinc-100 outline-none transition-colors focus:border-violet-500/50"
                  />
                </div>

                {/* Full description */}
                <div>
                  <label className="mb-1 block text-xs font-semibold uppercase tracking-wider text-zinc-400">
                    Full Description
                  </label>
                  <textarea
                    value={summary}
                    onChange={(e) => setSummary(e.target.value)}
                    rows={4}
                    maxLength={2000}
                    className="w-full resize-none rounded-xl border border-zinc-700 bg-zinc-800/50 px-4 py-3 text-sm text-zinc-100 outline-none transition-colors focus:border-violet-500/50"
                  />
                </div>
              </div>
            </Card>

            {/* Combat stats */}
            <Card>
              <h2 className="mb-4 text-sm font-bold uppercase tracking-wider text-zinc-400">
                Core Stats
              </h2>
              <div className="space-y-4">
                <StatSlider label="Power" value={stats.power} onChange={(v) => updateStat('power', v)} />
                <StatSlider label="Speed" value={stats.speed} onChange={(v) => updateStat('speed', v)} />
                <StatSlider label="Range" value={stats.range} onChange={(v) => updateStat('range', v)} />
                <StatSlider label="Durability" value={stats.durability} onChange={(v) => updateStat('durability', v)} />
                <StatSlider label="Precision" value={stats.precision} onChange={(v) => updateStat('precision', v)} />
              </div>
            </Card>

            {/* Traits */}
            <Card>
              <div className="mb-3 flex items-center justify-between">
                <h2 className="text-sm font-bold uppercase tracking-wider text-zinc-400">
                  Traits
                </h2>
                <Button type="button" variant="ghost" size="sm" onClick={addTrait}>
                  + Add Trait
                </Button>
              </div>
              {traits.length === 0 && (
                <p className="text-sm text-zinc-600">No traits defined.</p>
              )}
              <div className="space-y-2">
                {traits.map((t, i) => (
                  <div key={i} className="flex items-center gap-2">
                    <input
                      type="text"
                      value={t.key}
                      onChange={(e) => updateTrait(i, 'key', e.target.value)}
                      placeholder="Trait name"
                      className="w-1/3 rounded-lg border border-zinc-700 bg-zinc-800/50 px-3 py-2 text-sm text-zinc-100 placeholder-zinc-500 outline-none focus:border-violet-500/50"
                    />
                    <input
                      type="text"
                      value={t.value}
                      onChange={(e) => updateTrait(i, 'value', e.target.value)}
                      placeholder="Value"
                      className="flex-1 rounded-lg border border-zinc-700 bg-zinc-800/50 px-3 py-2 text-sm text-zinc-100 placeholder-zinc-500 outline-none focus:border-violet-500/50"
                    />
                    <button
                      type="button"
                      onClick={() => removeTrait(i)}
                      className="shrink-0 rounded-lg p-2 text-zinc-500 transition-colors hover:bg-zinc-800 hover:text-red-400"
                    >
                      <svg className="h-4 w-4" viewBox="0 0 20 20" fill="currentColor">
                        <path fillRule="evenodd" d="M4.293 4.293a1 1 0 011.414 0L10 8.586l4.293-4.293a1 1 0 111.414 1.414L11.414 10l4.293 4.293a1 1 0 01-1.414 1.414L10 11.414l-4.293 4.293a1 1 0 01-1.414-1.414L8.586 10 4.293 5.707a1 1 0 010-1.414z" clipRule="evenodd" />
                      </svg>
                    </button>
                  </div>
                ))}
              </div>
            </Card>

            {/* Abilities & Weaknesses */}
            <Card>
              <h2 className="mb-4 text-sm font-bold uppercase tracking-wider text-zinc-400">
                Abilities & Weaknesses
              </h2>
              <div className="space-y-4">
                <div>
                  <label className="mb-1 block text-xs font-semibold uppercase tracking-wider text-zinc-400">
                    Special Abilities
                  </label>
                  <textarea
                    value={specialAbilities}
                    onChange={(e) => setSpecialAbilities(e.target.value)}
                    rows={3}
                    maxLength={2000}
                    placeholder="Describe special abilities..."
                    className="w-full resize-none rounded-xl border border-zinc-700 bg-zinc-800/50 px-4 py-3 text-sm text-zinc-100 placeholder-zinc-500 outline-none transition-colors focus:border-violet-500/50"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold uppercase tracking-wider text-zinc-400">
                    Weaknesses
                  </label>
                  <textarea
                    value={weaknesses}
                    onChange={(e) => setWeaknesses(e.target.value)}
                    rows={3}
                    maxLength={2000}
                    placeholder="Describe weaknesses..."
                    className="w-full resize-none rounded-xl border border-zinc-700 bg-zinc-800/50 px-4 py-3 text-sm text-zinc-100 placeholder-zinc-500 outline-none transition-colors focus:border-violet-500/50"
                  />
                </div>
              </div>
            </Card>

            {/* Settings */}
            <Card>
              <h2 className="mb-4 text-sm font-bold uppercase tracking-wider text-zinc-400">
                Settings
              </h2>
              <div className="space-y-4">
                <div>
                  <label className="mb-1 block text-xs font-semibold uppercase tracking-wider text-zinc-400">
                    Visibility
                  </label>
                  <div className="flex gap-2">
                    {(['public', 'unlisted', 'private'] as const).map((v) => (
                      <button
                        key={v}
                        type="button"
                        onClick={() => setVisibility(v)}
                        className={[
                          'rounded-lg px-3 py-1.5 text-xs font-medium capitalize transition-colors',
                          visibility === v
                            ? 'bg-violet-600 text-white'
                            : 'bg-zinc-800 text-zinc-400 hover:bg-zinc-700 hover:text-zinc-200',
                        ].join(' ')}
                      >
                        {v}
                      </button>
                    ))}
                  </div>
                </div>

                <label className="flex items-center gap-3">
                  <input
                    type="checkbox"
                    checked={isOriginalConfirmed}
                    onChange={(e) => setIsOriginalConfirmed(e.target.checked)}
                    className="h-4 w-4 rounded border-zinc-600 bg-zinc-800 text-violet-500 accent-violet-500"
                  />
                  <span className="text-sm text-zinc-300">
                    Original character confirmed (admin verified)
                  </span>
                </label>
              </div>
            </Card>
          </div>

          {/* Right: Preview panel */}
          <div className="lg:sticky lg:top-20 lg:self-start">
            <Card>
              <h2 className="mb-4 text-sm font-bold uppercase tracking-wider text-zinc-400">
                Preview
              </h2>
              <div className="mb-4 flex justify-center">
                {displayImage ? (
                  <img
                    src={displayImage}
                    alt="Preview"
                    className="h-24 w-24 rounded-xl object-cover ring-2 ring-violet-500/30"
                  />
                ) : (
                  <div className="flex h-24 w-24 items-center justify-center rounded-xl bg-zinc-800 text-3xl font-bold text-zinc-500 ring-2 ring-violet-500/30">
                    {name ? name.charAt(0).toUpperCase() : '?'}
                  </div>
                )}
              </div>
              <h3 className="text-center text-lg font-black text-zinc-100">
                {name || 'Character Name'}
              </h3>
              <p className="mt-1 text-center text-sm text-zinc-400">
                {tagline || 'Character summary'}
              </p>
              <div className="mt-4">
                <StatRadar stats={stats} />
              </div>
              <div className="mt-2 grid grid-cols-5 gap-1 text-center">
                {(['power', 'speed', 'range', 'durability', 'precision'] as const).map(
                  (key) => (
                    <div key={key}>
                      <p className="text-[10px] uppercase text-zinc-500">
                        {key.slice(0, 3)}
                      </p>
                      <p className="text-xs font-semibold text-zinc-200">
                        {stats[key]}
                      </p>
                    </div>
                  ),
                )}
              </div>
            </Card>
          </div>
        </div>

        {/* Error */}
        {error && <p className="mt-4 text-sm text-red-400">{error}</p>}

        {/* Actions */}
        <div className="mt-6 flex justify-end gap-3">
          <a href="/admin/characters">
            <Button type="button" variant="ghost" size="md">
              Cancel
            </Button>
          </a>
          <Button
            type="submit"
            variant="primary"
            size="md"
            loading={submitting}
            disabled={name.trim().length < 2 || tagline.trim().length < 10}
          >
            Save Changes
          </Button>
        </div>
      </form>
    </div>
  );
}
