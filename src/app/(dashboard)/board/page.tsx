import { BoardView } from "@/components/board/board-view";

// Tablero automatico de conversaciones (reemplaza al kanban manual de
// /pipelines). Sin arrastrar tarjetas: ver src/lib/board/board-state.ts.
export default function BoardPage() {
  return <BoardView />;
}
