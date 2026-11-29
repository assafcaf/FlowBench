/**
 * The one card (design-system F2; Geist, Polaris Card): the raised surface, --r-lg, --sp-4 inside,
 * no ring and no shadow. `flush` drops the padding for media (a mini-graph, a list that draws its
 * own rows). A card groups one object; layout never needs one.
 */
import type { ReactNode } from 'react';

export function Card({ children, flush, as: Tag = 'div', className }: { children: ReactNode; flush?: boolean; as?: 'div' | 'section' | 'article' | 'li'; className?: string }) {
  return (
    <Tag className={['fb-card', flush ? 'is-flush' : '', className ?? ''].filter(Boolean).join(' ')}>
      {children}
    </Tag>
  );
}
