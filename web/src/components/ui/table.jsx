import { cn } from '@/lib/utils';

export const Table = ({ className, ...props }) => (
  <div className="relative w-full overflow-auto scroll-thin">
    <table className={cn('w-full caption-bottom text-sm', className)} {...props} />
  </div>
);
export const THead = ({ className, ...props }) => <thead className={cn('[&_tr]:border-b', className)} {...props} />;
export const TBody = ({ className, ...props }) => <tbody className={cn('[&_tr:last-child]:border-0', className)} {...props} />;
export const TR = ({ className, ...props }) => <tr className={cn('border-b transition-colors', className)} {...props} />;
export const TH = ({ className, ...props }) => (
  <th className={cn('h-10 px-3 text-left align-middle text-xs font-medium text-muted-foreground whitespace-nowrap', className)} {...props} />
);
export const TD = ({ className, ...props }) => <td className={cn('px-3 py-2.5 align-top', className)} {...props} />;

export const Skeleton = ({ className, ...props }) => <div className={cn('animate-pulse rounded-md bg-muted', className)} {...props} />;
