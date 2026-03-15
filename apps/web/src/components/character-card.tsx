import { Card } from './card';
import type { Character } from '@/lib/types';

export interface CharacterCardProps {
  character: Character;
}

export function CharacterCard({ character }: CharacterCardProps) {
  return (
    <a href={`/characters/${character.id}`} className="block">
      <Card className="group cursor-pointer">
        <div className="flex items-start gap-4">
          {/* Avatar */}
          {character.imageUrl ? (
            <img
              src={character.imageUrl}
              alt={character.name}
              className="h-16 w-16 shrink-0 rounded-xl object-cover ring-2 ring-zinc-700 transition-all group-hover:ring-violet-500/40"
            />
          ) : (
            <div className="flex h-16 w-16 shrink-0 items-center justify-center rounded-xl bg-zinc-800 text-2xl font-bold text-zinc-500 ring-2 ring-zinc-700 transition-all group-hover:ring-violet-500/40">
              {character.name.charAt(0).toUpperCase()}
            </div>
          )}

          {/* Info */}
          <div className="min-w-0 flex-1">
            <h3 className="truncate text-base font-bold text-zinc-100 transition-colors group-hover:text-violet-300">
              {character.name}
            </h3>
            <p className="mt-1 line-clamp-2 text-sm text-zinc-400">
              {character.tagline}
            </p>
            <p className="mt-2 text-xs text-zinc-600">
              {new Date(character.createdAt).toLocaleDateString()}
            </p>
          </div>
        </div>
      </Card>
    </a>
  );
}
