export interface DividerProps {
  orientation?: 'horizontal' | 'vertical';
  inset?: boolean;
  className?: string;
}

export function Divider({
  orientation = 'horizontal',
  inset = false,
  className = '',
}: DividerProps) {
  if (orientation === 'vertical') {
    return (
      <div
        role="separator"
        aria-orientation="vertical"
        data-slot="divider"
        className={['w-px self-stretch bg-border shrink-0', inset ? 'my-1' : '', className]
          .filter(Boolean)
          .join(' ')}
      />
    );
  }

  return (
    <hr
      data-slot="divider"
      className={['border-0 border-t border-border', inset ? 'mx-4' : 'w-full', className]
        .filter(Boolean)
        .join(' ')}
    />
  );
}
