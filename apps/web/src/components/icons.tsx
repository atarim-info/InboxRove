import type { ReactNode } from "react";

/** Only a decoration. The text beside an icon gives its meaning. */
function Icon({
  className,
  children,
}: {
  readonly className: string;
  readonly children: ReactNode;
}) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={`shrink-0 ${className}`}
    >
      {children}
    </svg>
  );
}

const TOOL = "size-6 text-brass";

export const CheckMailIcon = () => (
  <Icon className={TOOL}>
    <path d="M20 11a8 8 0 0 0-14.5-3.5L3 10M3 4v6h6M4 13a8 8 0 0 0 14.5 3.5L21 14m0 6v-6h-6" />
  </Icon>
);
export const MessagesIcon = () => (
  <Icon className={TOOL}>
    <path d="M3 5h18v14H3zM3 6l9 7 9-7" />
  </Icon>
);
export const AccountsIcon = () => (
  <Icon className={TOOL}>
    <circle cx="9" cy="8" r="4" />
    <path d="M2 20c0-4 3-6 7-6s7 2 7 6M16 4a4 4 0 0 1 0 8m2 2.500c2.500.700 4 2.500 4 5.500" />
  </Icon>
);
export const PhoneIcon = () => (
  <Icon className={TOOL}>
    <path d="M7 2h10v20H7zM11 19h2" />
  </Icon>
);
export const BellIcon = () => (
  <Icon className={TOOL}>
    <path d="M6 17V10a6 6 0 0 1 12 0v7l2 1H4zM10 21h4" />
  </Icon>
);
export const DetailsIcon = () => (
  <Icon className={TOOL}>
    <path d="M3 4h18v16H3zM3 13h18M7 17h8" />
  </Icon>
);
export const SignOutIcon = () => (
  <Icon className={TOOL}>
    <path d="M10 4H4v16h6M9 12h12m-4-4 4 4-4 4" />
  </Icon>
);

export const StarIcon = ({ isOn }: { readonly isOn: boolean }) => (
  <Icon className={`size-4 ${isOn ? "text-foreground" : "text-muted-foreground"}`}>
    <path
      d="m12 3 2.7 5.8 6.3.8-4.6 4.3 1.2 6.3L12 17.1l-5.6 3.1 1.2-6.3L3 9.6l6.3-.8z"
      className={isOn ? "fill-brass" : ""}
    />
  </Icon>
);

/** A closed envelope for an unread message, and an open one for a read message. */
export const EnvelopeIcon = ({ isOpen }: { readonly isOpen: boolean }) =>
  isOpen ? (
    <Icon className="size-4 text-muted-foreground">
      <path d="M3 10v10h18V10l-9-6zM3 10l9 6 9-6" />
    </Icon>
  ) : (
    <Icon className="size-4 text-foreground">
      <path d="M3 5h18v14H3z" className="fill-brass" />
      <path d="m3 6 9 7 9-7" />
    </Icon>
  );
