import * as React from 'react';
import { cn } from '@/lib/utils';

const field =
  'w-full rounded-md border border-input bg-background text-sm transition-colors duration-150 placeholder:text-faint hover:border-foreground/20 focus-visible:outline-none focus-visible:border-primary/60 focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50';

export const Input = React.forwardRef(({ className, type, ...props }, ref) => (
  <input type={type} ref={ref} className={cn('flex h-9 px-3 py-1', field, className)} {...props} />
));
Input.displayName = 'Input';

export const Textarea = React.forwardRef(({ className, ...props }, ref) => (
  <textarea ref={ref} className={cn('flex min-h-[72px] px-3 py-2', field, className)} {...props} />
));
Textarea.displayName = 'Textarea';

// A native select styled like the shadcn one: keyboard and phone pickers for free.
export const Select = React.forwardRef(({ className, children, ...props }, ref) => (
  <select ref={ref} className={cn(field, 'h-9 w-auto px-3', className)} {...props}>
    {children}
  </select>
));
Select.displayName = 'Select';

export const Label = ({ className, ...props }) => <label className={cn('text-xs font-medium text-muted-foreground', className)} {...props} />;
