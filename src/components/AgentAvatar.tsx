"use client";

import { getAgent } from "@/lib/agents/types";
import type { AgentRole } from "@/types";

const rings: Record<string, string> = {
  amber: "ring-amber-500",
  yellow: "ring-yellow-500",
  orange: "ring-orange-500",
  emerald: "ring-emerald-500",
  red: "ring-red-500",
  rose: "ring-rose-500",
  pink: "ring-pink-500",
  fuchsia: "ring-fuchsia-500",
};

interface AgentAvatarProps {
  role: AgentRole;
  isActive?: boolean;
  size?: "sm" | "md";
}

export function AgentAvatar({ role, isActive = false, size = "md" }: AgentAvatarProps) {
  const agent = getAgent(role);
  const sizeClasses = size === "sm" ? "w-8 h-8 text-base" : "w-10 h-10 text-xl";
  const ringColor = isActive ? `ring-2 ${rings[agent.color]}` : "";

  return (
    <div className="flex items-center gap-2 shrink-0">
      <div
        className={`${sizeClasses} ${ringColor} rounded-full bg-neutral-800 flex items-center justify-center ${isActive ? "animate-streaming-pulse" : ""}`}
      >
        {agent.avatar}
      </div>
      {size === "md" && (
        <div className="min-w-0">
          <div className="text-sm font-medium text-neutral-200 truncate">{agent.name}</div>
          <div className="text-xs text-neutral-500 truncate">{agent.title}</div>
        </div>
      )}
    </div>
  );
}
