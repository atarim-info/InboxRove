import { useColorScheme } from "react-native";

/** The same colors as the web page. See apps/web/src/styles.css. */
const LIGHT = {
  background: "#f7f4ec",
  card: "#fffdf8",
  text: "#252824",
  muted: "#64675f",
  border: "#d9d3c5",
  field: "#858173",
  primary: "#252824",
  onPrimary: "#fffdf8",
  link: "#1f4e8c",
  bar: "#252824",
  onBar: "#fffdf8",
  brass: "#d6b575",
  star: "#91703d",
  success: "#2f6242",
  warning: "#8a4b00",
  error: "#9b2f22",
  accounts: [
    "#1f4e8c",
    "#9b2f22",
    "#2f6242",
    "#6a3d8f",
    "#7a4a00",
    "#0f5f68",
    "#8f2d63",
    "#55571a",
  ] as readonly string[],
};

export type Theme = typeof LIGHT;

const DARK: Theme = {
  background: "#1d1e1a",
  card: "#272822",
  text: "#f1ecdf",
  muted: "#c0bcaf",
  border: "#515145",
  field: "#858275",
  primary: "#dcc18b",
  onPrimary: "#1d1e1a",
  link: "#8fb8ec",
  bar: "#171813",
  onBar: "#f1ecdf",
  brass: "#d6b575",
  star: "#d6b575",
  success: "#8fc79b",
  warning: "#f0a94a",
  error: "#f39a87",
  accounts: [
    "#8fb8ec",
    "#f39a87",
    "#8fc79b",
    "#c7a5e8",
    "#f0a94a",
    "#7fcad3",
    "#ec9cc4",
    "#c9c76a",
  ],
};

export const useTheme = (): Theme => (useColorScheme() === "dark" ? DARK : LIGHT);

/** Give the accounts in the order of the API. Then each account keeps its color. */
export function accountColors(
  theme: Theme,
  accounts: readonly { readonly id: string }[],
): ReadonlyMap<string, string> {
  const colors = theme.accounts;
  return new Map(
    accounts.map(({ id }, index) => [id, colors[index % colors.length] ?? theme.text]),
  );
}
