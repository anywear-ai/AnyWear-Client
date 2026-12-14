import { Spinner } from '@/components/ui/spinner';

export default function FullPageLoading() {
  return (
    <div className="fixed inset-0 flex flex-col items-center justify-center bg-muted z-50">
      <div className="relative">
        {/* Outer Spinner */}
        <Spinner aria-label="Loading AnyWear" className="size-16 text-primary" />
      </div>
      <h2 className="mt-4 text-xl font-semibold text-muted-foreground">AnyWear</h2>
      <p className="mt-2 text-sm text-muted-foreground animate-pulse">Setting up your wardrobe...</p>
    </div>
  );
}
