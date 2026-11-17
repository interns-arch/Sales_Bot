import * as React from 'react';
import { cn } from '@/lib/utils';

// A surface only where grouping means something: a hairline and the white canvas, no shadow.
export const Card = React.forwardRef(({ className, ...props }, ref) => (
  <div ref={ref} className={cn('rounded-lg border bg-card text-card-foreground transition-colors duration-200 hover:border-foreground/15', className)} {...props} />
));
Card.displayName = 'Card';
export const CardHeader = ({ className, ...props }) => <div className={cn('flex flex-col space-y-1.5 p-5', className)} {...props} />;
export const CardTitle = ({ className, ...props }) => <div className={cn('font-semibold leading-none tracking-tight', className)} {...props} />;
export const CardDescription = ({ className, ...props }) => <div className={cn('text-sm text-muted-foreground', className)} {...props} />;
export const CardContent = ({ className, ...props }) => <div className={cn('p-5 pt-0', className)} {...props} />;
