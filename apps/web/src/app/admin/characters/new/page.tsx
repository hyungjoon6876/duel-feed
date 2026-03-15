'use client';

import { useCallback, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Card } from '@/components/card';
import { Button } from '@/components/button';
import { StatSlider } from '@/components/stat-slider';
import { StatRadar } from '@/components/stat-radar';
import { apiFetch } from '@/lib/api-client';
import type { Character, CharacterStats } from '@/lib/types';

// ── Defaults ─────────────────────────────────────────────────────

const DEFAULT_STATS: CharacterStats = {
  power: 50,
  speed: 50,
  range: 50,
  durability: 50,
  precision: 50,
};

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

export default function AdminNewCharacterPage() {
  const router = useRouter();

  // Form state
  const [name, setName] = useState('');
  const [tagline, setTagline] = useState('');
  const [summary, setSummary] = useState('');
  const [stats, setStats] = useState<CharacterStats>({ ...DEFAULT_STATS });
  const [abilities, setAbilities] = useState('');
  const [fightingStyle, setFightingStyle] = useState('');
  const [weaknesses, setWeaknesses] = useState('');
  const [lore, setLore] = useState('');
  const [visibility, setVisibility] = useState<'public' | 'unlisted' | 'private'>('public');
  const [isOriginalConfirmed, setIsOriginalConfirmed] = useState(true);
  const [traits, setTraits] = useState<{ key: string; value: string }[]>([]);

  // Image state
  const [imageFile, setImageFile] = useState<File | null>(null);
  const [imagePreview, setImagePreview] = useState<string | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Submission state
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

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

    // Build traits object
    const traitsObj: Record<string, string> = {};
    for (const t of traits) {
      if (t.key.trim()) traitsObj[t.key.trim()] = t.value.trim();
    }

    // 1. Create character
    const res = await apiFetch<Character>('/characters', {
      method: 'POST',
      body: JSON.stringify({
        name: name.trim(),
        tagline: tagline.trim(),
        summary: summary.trim(),
        stats,
        abilities: abilities.trim() || undefined,
        fightingStyle: fightingStyle.trim() || undefined,
        weaknesses: weaknesses.trim() || undefined,
        lore: lore.trim() || undefined,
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

    const characterId = res.data.id;

    // 2. Upload image if selected
    if (imageFile) {
      try {
        await uploadImage(characterId, imageFile);
      } catch {
        // Image upload failure is non-blocking: character was created
        console.error('Image upload failed');
      }
    }

    // 3. Redirect to character list
    router.push('/admin/characters');
    setSubmitting(false);
  }

  return (
    <div>
      {/* Breadcrumb */}
      <div className="mb-6 flex items-center gap-2 text-sm text-zinc-500">
        <a href="/admin/characters" className="hover:text-zinc-300">
          Characters
        </a>
        <span className="text-zinc-700">/</span>
        <span className="text-zinc-300">New</span>
      </div>

      <h1 className="mb-6 text-xl font-black text-zinc-100">
        Add Character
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
                    {imagePreview ? (
                      <div className="flex flex-col items-center gap-3">
                        <img
                          src={imagePreview}
                          alt="Preview"
                          className="h-32 w-32 rounded-xl object-cover ring-2 ring-violet-500/30"
                        />
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            clearImage();
                          }}
                          className="text-xs text-red-400 hover:text-red-300"
                        >
                          Remove image
                        </button>
                      </div>
                    ) : (
                      <div className="flex flex-col items-center gap-2">
                        <svg className="h-8 w-8 text-zinc-500" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
                          <path strokeLinecap="round" strokeLinejoin="round" d="M2.25 15.75l5.159-5.159a2.25 2.25 0 013.182 0l5.159 5.159m-1.5-1.5l1.409-1.409a2.25 2.25 0 013.182 0l2.909 2.909M3 21h18a2.25 2.25 0 002.25-2.25V5.25A2.25 2.25 0 0021 3H3a2.25 2.25 0 00-2.25 2.25v13.5A2.25 2.25 0 003 21z" />
                        </svg>
                        <p className="text-sm text-zinc-400">
                          Drop image here or <span className="text-violet-400">click to browse</span>
                        </p>
                        <p className="text-xs text-zinc-600">
                          PNG, JPG, WebP up to 5MB
                        </p>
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
                    placeholder="Character name"
                    className="w-full rounded-xl border border-zinc-700 bg-zinc-800/50 px-4 py-2.5 text-sm text-zinc-100 placeholder-zinc-500 outline-none transition-colors focus:border-violet-500/50"
                  />
                </div>

                {/* Tagline / Summary */}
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
                    placeholder="A short description of the character"
                    className="w-full resize-none rounded-xl border border-zinc-700 bg-zinc-800/50 px-4 py-2.5 text-sm text-zinc-100 placeholder-zinc-500 outline-none transition-colors focus:border-violet-500/50"
                  />
                </div>

                {/* Detailed description */}
                <div>
                  <label className="mb-1 block text-xs font-semibold uppercase tracking-wider text-zinc-400">
                    Full Description
                  </label>
                  <textarea
                    value={summary}
                    onChange={(e) => setSummary(e.target.value)}
                    rows={4}
                    maxLength={2000}
                    placeholder="Background, personality, fighting style..."
                    className="w-full resize-none rounded-xl border border-zinc-700 bg-zinc-800/50 px-4 py-3 text-sm text-zinc-100 placeholder-zinc-500 outline-none transition-colors focus:border-violet-500/50"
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
                <p className="text-sm text-zinc-600">
                  No traits added. Click &ldquo;Add Trait&rdquo; to define key-value pairs.
                </p>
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

            {/* Character Profile (LLM 판정용) */}
            <Card>
              <h2 className="mb-4 text-sm font-bold uppercase tracking-wider text-zinc-400">
                캐릭터 프로필 (AI 대결 판정에 사용)
              </h2>
              <div className="space-y-4">
                <div>
                  <label className="mb-1 block text-xs font-semibold uppercase tracking-wider text-zinc-400">
                    능력/기술 상세
                  </label>
                  <textarea
                    value={abilities}
                    onChange={(e) => setAbilities(e.target.value)}
                    rows={4}
                    maxLength={2000}
                    placeholder="초음속 이동이 가능하며, 10km 반경의 중력장을 조작할 수 있다. 에너지 흡수를 통해 상대의 공격을 자신의 힘으로 전환..."
                    className="w-full resize-none rounded-xl border border-zinc-700 bg-zinc-800/50 px-4 py-3 text-sm text-zinc-100 placeholder-zinc-500 outline-none transition-colors focus:border-violet-500/50"
                  />
                  <p className="mt-1 text-xs text-zinc-500">{abilities.length}/2000</p>
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold uppercase tracking-wider text-zinc-400">
                    전투 스타일
                  </label>
                  <textarea
                    value={fightingStyle}
                    onChange={(e) => setFightingStyle(e.target.value)}
                    rows={3}
                    maxLength={1000}
                    placeholder="원거리에서 중력파를 이용한 견제 후 순간이동으로 근접 전투로 전환하는 패턴. 방어보다 공격을 선호..."
                    className="w-full resize-none rounded-xl border border-zinc-700 bg-zinc-800/50 px-4 py-3 text-sm text-zinc-100 placeholder-zinc-500 outline-none transition-colors focus:border-violet-500/50"
                  />
                  <p className="mt-1 text-xs text-zinc-500">{fightingStyle.length}/1000</p>
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold uppercase tracking-wider text-zinc-400">
                    약점
                  </label>
                  <textarea
                    value={weaknesses}
                    onChange={(e) => setWeaknesses(e.target.value)}
                    rows={3}
                    maxLength={1000}
                    placeholder="물 속성 공격에 취약하고, 능력 사용 후 5분간 무방비 상태. 장시간 전투 시 체력 소모가 극심..."
                    className="w-full resize-none rounded-xl border border-zinc-700 bg-zinc-800/50 px-4 py-3 text-sm text-zinc-100 placeholder-zinc-500 outline-none transition-colors focus:border-violet-500/50"
                  />
                  <p className="mt-1 text-xs text-zinc-500">{weaknesses.length}/1000</p>
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold uppercase tracking-wider text-zinc-400">
                    배경 스토리
                  </label>
                  <textarea
                    value={lore}
                    onChange={(e) => setLore(e.target.value)}
                    rows={4}
                    maxLength={2000}
                    placeholder="은하 연합군 출신의 전직 사령관으로, 금지된 중력 실험 사고로 초능력을 얻었다..."
                    className="w-full resize-none rounded-xl border border-zinc-700 bg-zinc-800/50 px-4 py-3 text-sm text-zinc-100 placeholder-zinc-500 outline-none transition-colors focus:border-violet-500/50"
                  />
                  <p className="mt-1 text-xs text-zinc-500">{lore.length}/2000</p>
                </div>
              </div>
            </Card>

            {/* Settings */}
            <Card>
              <h2 className="mb-4 text-sm font-bold uppercase tracking-wider text-zinc-400">
                Settings
              </h2>
              <div className="space-y-4">
                {/* Visibility */}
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

                {/* Original confirmation */}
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

              {/* Avatar preview */}
              <div className="mb-4 flex justify-center">
                {imagePreview ? (
                  <img
                    src={imagePreview}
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

              {/* Radar preview */}
              <div className="mt-4">
                <StatRadar stats={stats} />
              </div>

              {/* Stat values */}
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
            Create Character
          </Button>
        </div>
      </form>
    </div>
  );
}
