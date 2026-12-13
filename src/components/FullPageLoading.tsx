export default function FullPageLoading() {
  return (
    <div className="fixed inset-0 flex flex-col items-center justify-center bg-muted z-50">
      <div className="relative">
        {/* Outer Spinner */}
        <div className="w-16 h-16 border-4 border-primary border-t-indigo-600 rounded-full animate-spin"></div>
      </div>
      <h2 className="mt-4 text-xl font-semibold text-muted-foreground">AnyWear</h2>
      <p className="mt-2 text-sm text-muted-foreground animate-pulse">Setting up your wardrobe...</p>
    </div>
  );
}
