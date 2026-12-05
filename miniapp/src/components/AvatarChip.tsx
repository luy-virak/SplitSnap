import { getAvatarColors, getDisplayName, getInitials } from "../lib/format";
import type { UserPublic } from "../types/api";

interface AvatarChipProps {
  user: UserPublic;
  size?: "xs" | "sm" | "md";
  showOnlineDot?: boolean;
  ring?: boolean;
}

const SIZE_CLASSES = {
  xs: "w-6 h-6 text-[10px]",
  sm: "w-7 h-7 text-[11px]",
  md: "w-9 h-9 text-[13px]",
};

export function AvatarChip({
  user,
  size = "sm",
  showOnlineDot = false,
  ring = false,
}: AvatarChipProps) {
  const name = getDisplayName(user);
  const initials = getInitials(name);
  const colors = getAvatarColors(user.telegram_id);

  return (
    <span className="relative inline-flex shrink-0">
      {user.avatar_url ? (
        <img
          src={user.avatar_url}
          alt={name}
          className={`${SIZE_CLASSES[size]} rounded-full object-cover ${
            ring ? "ring-2 ring-card" : ""
          }`}
        />
      ) : (
        <span
          style={{ backgroundColor: colors.bg, color: colors.text }}
          className={`${SIZE_CLASSES[size]} inline-flex items-center justify-center rounded-full font-semibold select-none ${
            ring ? "ring-2 ring-card" : ""
          }`}
        >
          {initials}
        </span>
      )}
      {showOnlineDot && (
        <span
          aria-label="Active"
          className="absolute -bottom-0.5 -right-0.5 w-2.5 h-2.5 rounded-full bg-success-accent ring-2 ring-card"
        />
      )}
    </span>
  );
}
