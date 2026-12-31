import { cn } from "@/lib/utils";

export function FollowToggle({ subject, isFollowing, onChange }: { subject: string; isFollowing: boolean; onChange: (isFollowing: boolean) => void }) {
  return (
    <button
      type="button"
      aria-pressed={isFollowing}
      onClick={() => onChange(!isFollowing)}
      className={cn("flex items-center gap-2 rounded-md border bg-nested px-3 py-2 text-xs font-medium leading-none", !isFollowing && "text-muted-foreground")}
    >
      <span className={cn("h-2 w-2 rounded-full", isFollowing ? "bg-emerald-500" : "bg-muted-foreground")} aria-hidden />
      Follow new {subject}
    </button>
  );
}
