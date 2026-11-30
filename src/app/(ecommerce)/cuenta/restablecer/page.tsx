import { Metadata } from "next";
import { validateCustomerPasswordResetTokenAction } from "@/server/actions/ecommerce/customerPasswordResetActions";
import { ResetPasswordView } from "@/components/auth/ResetPasswordView";

export const metadata: Metadata = {
  title: "Restablecer contraseña • Matacos Deportes | Saavedra 241, Formosa",
  description:
    "Definí una nueva contraseña para tu cuenta de cliente en Matacos Deportes.",
};

export const dynamic = "force-dynamic";

interface RestablecerPasswordPageProps {
  searchParams?: Promise<{
    token?: string;
  }>;
}

export default async function RestablecerPasswordPage({
  searchParams,
}: RestablecerPasswordPageProps) {
  const resolved = searchParams ? await searchParams : {};
  const token = typeof resolved.token === "string" ? resolved.token.trim() : "";

  const initialValidation = await validateCustomerPasswordResetTokenAction(token);

  return (
    <ResetPasswordView
      token={token}
      initialValidation={initialValidation}
    />
  );
}
