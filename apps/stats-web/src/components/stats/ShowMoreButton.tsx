export function ShowMoreButton({ onClick, isLoading = false, subject }: { onClick: () => void; isLoading?: boolean; subject?: string }) {
  return (
    <button
      type="button"
      disabled={isLoading}
      onClick={onClick}
      aria-label={subject && `Show more ${subject}`}
      className="self-center rounded-md border px-3 py-2 text-xs font-medium hover:border-border-strong hover:bg-nested disabled:opacity-60"
    >
      {isLoading ? "Loading…" : "Show more"}
    </button>
  );
}
