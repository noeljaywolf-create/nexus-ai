/**
 * Route-transition skeleton for the workspace shell. Shown by Next.js while
 * the next page segment loads; purely structural placeholders — no data,
 * counts, or statuses are implied.
 */
export default function AppLoading() {
  return (
    <div className="ws-overview" aria-hidden="true">
      <div className="loading-shimmer mb-3 h-3 w-40 rounded-full" />
      <div className="loading-shimmer h-9 w-64 max-w-full rounded-xl" />
      <div className="loading-bar-track mt-4 h-1.5 w-56 max-w-full">
        <span className="loading-bar-thumb block" />
      </div>
      <div className="mt-6 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {Array.from({ length: 4 }).map((_, i) => (
          <div key={i} className="card p-4">
            <div className="loading-shimmer h-3 w-1/2 rounded-full" />
            <div className="loading-shimmer mt-3 h-8 w-2/3 rounded-lg" />
            <div className="loading-shimmer mt-2 h-3 w-3/4 rounded-full" />
          </div>
        ))}
      </div>
      <div className="card mt-4 p-5">
        <div className="loading-shimmer h-4 w-48 rounded-full" />
        <div className="mt-4 space-y-3">
          <div className="loading-shimmer h-36 w-full rounded-xl" />
          <div className="loading-shimmer h-4 w-full rounded-full" />
          <div className="loading-shimmer h-4 w-5/6 rounded-full" />
          <div className="loading-shimmer h-4 w-2/3 rounded-full" />
        </div>
      </div>
      <span className="sr-only" role="status">Loading workspace page…</span>
    </div>
  );
}
