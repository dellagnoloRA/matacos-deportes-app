import { redirect } from "next/navigation";

export const dynamic = "force-dynamic";

export default function AdminEnviosPage() {
  redirect("/admin?tab=envios");
}
