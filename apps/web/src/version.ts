import app from "../package.json" with { type: "json" };

/** Returns for example "0.1.0 · 3f315ac". Without a correct commit ID, it has only the number. */
export const versionText = (version: string, commit: string | undefined): string =>
  commit && /^[0-9a-f]{7,40}$/.test(commit) ? `${version} · ${commit.slice(0, 7)}` : version;

/** The build sets the commit ID. A build does not run git, because the images have no history. */
export const VERSION = versionText(app.version, import.meta.env.VITE_APP_COMMIT);
