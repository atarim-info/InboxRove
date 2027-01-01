import { Link, Navigate, Route, Routes, useLocation } from "react-router";
import { errorText } from "./api/error-text.js";
import { Button, CenteredPage, ErrorNote } from "./components/controls.js";
import { AccountsPage } from "./pages/AccountsPage.js";
import { AddAccountPage } from "./pages/AddAccountPage.js";
import { LoginPage } from "./pages/LoginPage.js";
import { MonitorPage } from "./pages/MonitorPage.js";
import { PhonesPage } from "./pages/PhonesPage.js";
import { useSession } from "./session/use-session.js";
import { NewMailNotice } from "./tab/NewMailNotice.js";
import { useNewMail } from "./tab/use-new-mail.js";

export function App({ fetch: fetchFunction }: { readonly fetch: typeof fetch }) {
  const { api, state, signIn, signOut, check } = useSession(fetchFunction);
  const { reportCounts, notice, closeNotice } = useNewMail(api, state.status === "signed-in");
  const location = useLocation();

  if (state.status === "loading") {
    return (
      <CenteredPage>
        <p role="status">Loading…</p>
      </CenteredPage>
    );
  }
  if (state.status === "failed") {
    return (
      <CenteredPage>
        <ErrorNote>{errorText(state.error)}</ErrorNote>
        <Button onClick={check}>Try again</Button>
      </CenteredPage>
    );
  }
  if (state.status === "signed-out") {
    return (
      <Routes>
        <Route path="/login" element={<LoginPage signIn={signIn} />} />
        <Route
          path="*"
          element={<Navigate to="/login" replace state={{ from: location.pathname }} />}
        />
      </Routes>
    );
  }
  // After the login, the owner returns to the page that asked for it.
  const from = (location.state as { from?: string } | null)?.from ?? "/";
  return (
    <>
      <Routes>
        <Route path="/login" element={<Navigate to={from} replace />} />
        <Route
          path="/"
          element={<MonitorPage api={api} signOut={signOut} onCounts={reportCounts} />}
        />
        <Route path="/accounts" element={<AccountsPage api={api} signOut={signOut} />} />
        <Route path="/accounts/new" element={<AddAccountPage api={api} signOut={signOut} />} />
        <Route path="/phones" element={<PhonesPage api={api} signOut={signOut} />} />
        <Route
          path="*"
          element={
            <CenteredPage>
              <h1 className="text-lg font-semibold">Page not found</h1>
              <Link to="/" className="text-primary underline">
                Go to the mailboxes
              </Link>
            </CenteredPage>
          }
        />
      </Routes>
      <NewMailNotice text={notice} onClose={closeNotice} />
    </>
  );
}
