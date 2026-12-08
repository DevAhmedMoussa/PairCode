import type { AwarenessUser } from "@paircode/protocol";
import { safeColor } from "@paircode/editor";

/** A user's avatar ring in their cursor colour (GitHub picture, or their initial). */
export function Avatar({ user, size = 24 }: { user: AwarenessUser; size?: number }) {
  const color = safeColor(user.color);
  const initial = user.name.trim().charAt(0).toUpperCase() || "?";
  const src = user.avatarUrl.startsWith("https://") ? user.avatarUrl : null;
  return (
    <span
      className="relative inline-grid shrink-0 place-items-center overflow-hidden rounded-full text-[11px] font-semibold text-white"
      style={{ width: size, height: size, backgroundColor: color, boxShadow: `0 0 0 2px ${color}` }}
    >
      {src ? (
        // eslint-disable-next-line @next/next/no-img-element -- remote avatar, sized inline
        <img src={src} alt="" width={size} height={size} referrerPolicy="no-referrer" />
      ) : (
        initial
      )}
    </span>
  );
}

/** Small coloured dots for the people currently in a file. */
export function PeopleDots({ users }: { users: AwarenessUser[] }) {
  if (users.length === 0) return null;
  return (
    <span className="ml-auto flex shrink-0 -space-x-1" title={users.map((u) => u.name).join(", ")}>
      {users.slice(0, 4).map((u) => (
        <span
          key={u.id}
          className="h-2 w-2 rounded-full ring-1 ring-[#181818]"
          style={{ backgroundColor: safeColor(u.color) }}
        />
      ))}
    </span>
  );
}
