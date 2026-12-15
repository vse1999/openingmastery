export interface KbdProps {
  children: string;
  className?: string;
}

/**
 * Console-style keyboard shortcut chip (aria-hidden; only shown in Console style,
 * and only next to buttons whose keyboard shortcut already exists in code).
 */
export function Kbd({ children, className = '' }: KbdProps) {
  return (
    <kbd
      aria-hidden="true"
      data-slot="kbd"
      className={className}
    >
      {children}
    </kbd>
  );
}
