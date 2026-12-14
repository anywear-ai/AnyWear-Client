import { Spinner } from '@/components/ui/spinner';

export default function FullPageLoading() {
  return (
    <div className="fixed inset-0 z-50 flex flex-col items-center justify-center bg-muted">
      <Spinner aria-label="Loading AnyWear" />
      <h2 className="mt-4 text-xl font-semibold text-muted-foreground">AnyWear</h2>
      <p className="mt-2 text-sm text-muted-foreground">Setting up your wardrobe...</p>
    </div>
  );
}
