import type { ButtonHTMLAttributes, ReactNode } from 'react';
import styles from './Button.module.css';

type Variant = 'default' | 'primary' | 'quiet' | 'danger';
type Size = 'sm' | 'md' | 'lg';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  readonly variant?: Variant;
  readonly size?: Size;
  readonly block?: boolean;
  readonly children: ReactNode;
}

const VARIANT_CLASS: Record<Variant, string | undefined> = {
  default: undefined,
  primary: styles.primary,
  quiet: styles.quiet,
  danger: styles.danger,
};

const SIZE_CLASS: Record<Size, string | undefined> = {
  sm: styles.sm,
  md: undefined,
  lg: styles.lg,
};

export function Button({
  variant = 'default',
  size = 'md',
  block = false,
  className,
  type = 'button',
  children,
  ...rest
}: ButtonProps) {
  const classes = [
    styles.button,
    VARIANT_CLASS[variant],
    SIZE_CLASS[size],
    block ? styles.block : undefined,
    className,
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <button type={type} className={classes} {...rest}>
      {children}
    </button>
  );
}
