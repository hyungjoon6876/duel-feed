import type { HTMLAttributes, ReactNode } from 'react';

export interface CardProps extends HTMLAttributes<HTMLDivElement> {
  children: ReactNode;
}

export function Card({ children, className = '', ...rest }: CardProps) {
  return (
    <div
      className={[
        'rounded-2xl border border-zinc-800 bg-zinc-900/60 p-5',
        'transition-all duration-200',
        'hover:border-zinc-700 hover:bg-zinc-900/80 hover:shadow-lg hover:shadow-violet-500/5',
        className,
      ].join(' ')}
      {...rest}
    >
      {children}
    </div>
  );
}
