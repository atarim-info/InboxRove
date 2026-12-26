import type { ButtonHTMLAttributes, ReactNode } from "react";

export function Button({
  isPrimary = false,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { readonly isPrimary?: boolean }) {
  const colors = isPrimary
    ? "border-primary bg-primary text-primary-foreground hover:opacity-90"
    : "border-border bg-background hover:bg-accent";
  return (
    <button
      type="button"
      {...props}
      className={`cursor-pointer rounded border px-2.5 py-1 text-sm disabled:cursor-default disabled:opacity-50 ${colors}`}
    />
  );
}

export function ErrorNote({ children }: { readonly children: ReactNode }) {
  return (
    <p role="alert" className="rounded border border-error px-2.5 py-1.5 text-sm">
      {children}
    </p>
  );
}

/** A page with one small box in the middle. */
export function CenteredPage({ children }: { readonly children: ReactNode }) {
  return (
    <main className="flex min-h-dvh items-center justify-center p-4">
      <div className="flex w-full max-w-sm flex-col gap-4 rounded-lg border border-border bg-sidebar p-6">
        {children}
      </div>
    </main>
  );
}
