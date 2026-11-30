import { redirect } from "next/navigation";
import AdminClient from "./admin-client";

// Admin dashboard is dev-only: it runs with `npm run dev` on this
// computer, with scans stored in the Google Sheet. Redirecting to / in
// production removes the dashboard from the public site entirely so
// no JS bundle, no localStorage token, no /?adminToken=… setup link
// ever ships to a real visitor's browser.
export default function AdminPage() {
  if (process.env.NODE_ENV === "production") {
    redirect("/");
  }
  return <AdminClient />;
}
