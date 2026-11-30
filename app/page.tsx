import { redirect } from "next/navigation";

// The tracker runs locally only; the scanner dashboard lives at /admin.
export default function Home() {
  redirect("/admin");
}
