// ============================================================
// /privacy — public privacy policy page.
//
// Required by Meta for Developers (App Settings → "Privacy Policy
// URL") before the app can be switched to Live mode. It must be
// reachable without signing in, so it lives outside `(auth)` and
// `(dashboard)` and is not listed in the middleware's protectedPaths.
// ============================================================

import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Política de privacidad | Agent Free",
  description:
    "Política de privacidad de Agent Free, el CRM de WhatsApp de Innova App Studio.",
};

const CONTACT_EMAIL = "innovaappstudio.ia@gmail.com";

export default function PrivacyPage() {
  return (
    <main className="mx-auto max-w-3xl px-6 py-12 text-sm leading-relaxed text-foreground">
      <h1 className="mb-2 text-3xl font-semibold">Política de privacidad</h1>
      <p className="mb-8 text-muted-foreground">
        Agent Free (Agent Free WhatsApp) — Innova App Studio. Última
        actualización: 17 de diciembre de 2026.
      </p>

      <section className="mb-6 space-y-2">
        <h2 className="text-xl font-semibold">1. Quiénes somos</h2>
        <p>
          Agent Free es una aplicación web de gestión de clientes (CRM) que
          permite a una empresa atender y organizar sus conversaciones de
          WhatsApp. Es desarrollada y operada por Innova App Studio. Para
          cualquier consulta sobre privacidad escríbenos a{" "}
          <a className="underline" href={`mailto:${CONTACT_EMAIL}`}>
            {CONTACT_EMAIL}
          </a>
          .
        </p>
      </section>

      <section className="mb-6 space-y-2">
        <h2 className="text-xl font-semibold">2. Qué datos tratamos</h2>
        <ul className="list-disc space-y-1 pl-6">
          <li>
            Datos de la cuenta de la empresa y de sus usuarios: nombre, correo
            electrónico y rol dentro del equipo.
          </li>
          <li>
            Datos de los contactos de la empresa: nombre, número de teléfono de
            WhatsApp, etiquetas, notas, negocios y pedidos asociados.
          </li>
          <li>
            Contenido de las conversaciones de WhatsApp entre la empresa y sus
            clientes: mensajes de texto, notas de voz, imágenes, documentos y
            su estado de entrega, recibidos a través de la API de WhatsApp
            Business Platform de Meta.
          </li>
          <li>
            Si la empresa lo activa: datos de calendario (Google Calendar) y
            datos del anuncio de origen cuando un cliente escribe desde un
            anuncio de Facebook o Instagram.
          </li>
          <li>
            Datos técnicos mínimos para el funcionamiento y la seguridad del
            servicio (registros de errores y de acceso).
          </li>
        </ul>
      </section>

      <section className="mb-6 space-y-2">
        <h2 className="text-xl font-semibold">3. Para qué los usamos</h2>
        <p>
          Usamos los datos únicamente para prestar el servicio: mostrar y
          responder conversaciones, organizar contactos y pedidos, enviar
          notificaciones al equipo, agendar citas y, si la empresa activa el
          asistente de inteligencia artificial, generar respuestas sugeridas o
          automáticas. No vendemos datos personales ni los usamos para
          publicidad de terceros.
        </p>
      </section>

      <section className="mb-6 space-y-2">
        <h2 className="text-xl font-semibold">4. Con quién los compartimos</h2>
        <p>
          Solo con los proveedores necesarios para operar el servicio, que
          actúan por nuestra cuenta: Meta (WhatsApp Business Platform),
          Supabase (base de datos y autenticación), Vercel (alojamiento),
          Google (Calendar y notificaciones push de Firebase, cuando se usan)
          y el proveedor de inteligencia artificial que la empresa configure.
          Cuando el asistente de IA está activo, el contenido necesario de la
          conversación se envía a ese proveedor para generar la respuesta.
        </p>
      </section>

      <section className="mb-6 space-y-2">
        <h2 className="text-xl font-semibold">5. Conservación y seguridad</h2>
        <p>
          Conservamos los datos mientras la cuenta de la empresa esté activa o
          sea necesario para prestar el servicio. Cada empresa solo accede a
          sus propios datos mediante controles de acceso por cuenta, y las
          credenciales sensibles se almacenan cifradas. Ningún sistema es
          infalible, pero aplicamos medidas razonables para proteger la
          información.
        </p>
      </section>

      <section className="mb-6 space-y-2">
        <h2 className="text-xl font-semibold">
          6. Tus derechos y eliminación de datos
        </h2>
        <p>
          Puedes pedir acceso, corrección o eliminación de tus datos
          personales, o la eliminación completa de una cuenta, escribiendo a{" "}
          <a className="underline" href={`mailto:${CONTACT_EMAIL}`}>
            {CONTACT_EMAIL}
          </a>{" "}
          con el asunto «Eliminación de datos» e indicando el número de
          teléfono o el correo asociado. Atenderemos la solicitud en un plazo
          máximo de 30 días. Si eres cliente final de una empresa que usa Agent
          Free, también puedes dirigirte directamente a esa empresa, que es la
          responsable de sus conversaciones.
        </p>
      </section>

      <section className="mb-6 space-y-2">
        <h2 className="text-xl font-semibold">7. Cambios en esta política</h2>
        <p>
          Podemos actualizar esta política. La versión vigente estará siempre
          disponible en esta página, con su fecha de actualización.
        </p>
      </section>

      <hr className="my-10 border-border" />

      <h2 className="mb-2 text-2xl font-semibold">Privacy Policy (English)</h2>
      <p className="mb-4 text-muted-foreground">
        Agent Free (Agent Free WhatsApp) — Innova App Studio. Last updated:
        December 17, 2026.
      </p>
      <p className="mb-3">
        Agent Free is a web CRM that lets a business manage its WhatsApp
        conversations. We process account details of the business and its
        users, contact details (name and WhatsApp phone number), conversation
        content received through Meta&apos;s WhatsApp Business Platform, and,
        when enabled, calendar data and ad-origin data. We use this data only
        to provide the service; we do not sell personal data or use it for
        third-party advertising.
      </p>
      <p className="mb-3">
        We share data only with the providers needed to operate the service:
        Meta (WhatsApp Business Platform), Supabase (database and
        authentication), Vercel (hosting), Google (Calendar and Firebase push
        notifications, when used) and the AI provider the business configures.
      </p>
      <p className="mb-3">
        Data is kept while the business account is active or as needed to
        provide the service. To request access, correction or deletion of your
        data, or deletion of an account, email{" "}
        <a className="underline" href={`mailto:${CONTACT_EMAIL}`}>
          {CONTACT_EMAIL}
        </a>{" "}
        with the subject &quot;Data deletion&quot;; we will respond within 30
        days.
      </p>
    </main>
  );
}
