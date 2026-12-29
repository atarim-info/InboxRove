import type { ButtonHTMLAttributes, ReactNode } from "react";
import { NavLink } from "react-router";

const TOOL_CLASS =
  "flex min-w-14 cursor-pointer flex-col items-center gap-0.5 rounded-md border px-2 py-1 text-xs hover:bg-bar-accent disabled:cursor-default disabled:opacity-50";

export function ToolButton({
  icon,
  children,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { readonly icon: ReactNode }) {
  return (
    <button type="button" {...props} className={`${TOOL_CLASS} border-transparent`}>
      {icon}
      {children}
    </button>
  );
}

/** A link to a page. The page that is open has a border. */
export function ToolLink({
  to,
  icon,
  children,
}: {
  readonly to: string;
  readonly icon: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <NavLink
      to={to}
      end={to === "/"}
      className={({ isActive }) =>
        `${TOOL_CLASS} ${isActive ? "border-bar-border bg-bar-accent" : "border-transparent"}`
      }
    >
      {icon}
      {children}
    </NavLink>
  );
}
