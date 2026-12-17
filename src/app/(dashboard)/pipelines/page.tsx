import { permanentRedirect } from "next/navigation";

// El kanban manual de pipelines se reemplazo por el Tablero automatico
// (/board) y la lista de Pedidos (/orders). Los componentes de deals siguen
// en src/components/pipelines/ (DealForm se reutiliza en /orders); aqui solo
// redirigimos los enlaces y marcadores viejos.
export default function PipelinesPage() {
  permanentRedirect("/orders");
}
