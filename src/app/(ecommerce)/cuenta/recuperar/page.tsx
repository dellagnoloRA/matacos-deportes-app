import { Metadata } from "next";
import { ForgotPasswordView } from "@/components/auth/ForgotPasswordView";

export const metadata: Metadata = {
  title: "Recuperar contraseña • Matacos Deportes | Saavedra 241, Formosa",
  description:
    "Solicitá un enlace por correo electrónico para restablecer la contraseña de tu cuenta en Matacos Deportes.",
};

export const dynamic = "force-dynamic";

export default function RecuperarPasswordPage() {
  return <ForgotPasswordView />;
}
