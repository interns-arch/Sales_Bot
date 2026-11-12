import { cva } from 'class-variance-authority';
import { cn } from '@/lib/utils';

// STATUS AS A MARK, NOT A PILL: a small dot and the word, so a table full of states stays readable.
// Only "bad" carries its colour into the text; everything else stays in the type colour.
const badgeVariants = cva('inline-flex items-center gap-1.5 whitespace-nowrap text-xs font-medium leading-5 transition-colors', {
  variants: {
    variant: {
      default: 'rounded-sm bg-primary px-1.5 text-primary-foreground',
      secondary: 'rounded-sm border border-border px-1.5 text-muted-foreground',
      outline: 'rounded-sm border border-border px-1.5 text-foreground',
      ok: 'text-charcoal before:size-1.5 before:shrink-0 before:rounded-full before:bg-ok',
      wait: 'text-charcoal before:size-1.5 before:shrink-0 before:rounded-full before:bg-wait',
      bad: 'text-bad before:size-1.5 before:shrink-0 before:rounded-full before:bg-bad',
      info: 'text-muted-foreground before:size-1.5 before:shrink-0 before:rounded-full before:bg-faint',
    },
  },
  defaultVariants: { variant: 'default' },
});

export function Badge({ className, variant, ...props }) {
  return <span className={cn(badgeVariants({ variant }), className)} {...props} />;
}
