"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import {
  emptyBoard,
  fetchBoard,
  type BoardResult,
  type FetchBoardOptions,
} from "@/lib/board/queries";

/** Espera (ms) tras un evento de tiempo real antes de volver a leer el tablero. */
export const BOARD_REFRESH_DEBOUNCE_MS = 500;

export interface UseBoardResult extends BoardResult {
  loading: boolean;
  error: string | null;
  /** Relee el tablero ya (sin esperar el debounce). */
  refresh: () => Promise<void>;
}

/**
 * Tablero automático de conversaciones en tiempo real.
 *
 * Se suscribe (mismo patrón que `use-realtime.ts`) a cambios en
 * `conversations`, `messages` y `conversation_appointments` de la cuenta y
 * relee la vista `conversation_board` con debounce de ~500 ms, así una
 * ráfaga de mensajes provoca una sola lectura. El estado de cada tarjeta lo
 * calcula la base de datos, por eso no hay que mover nada a mano.
 *
 * `messages` no tiene `account_id`, así que no se puede filtrar en el
 * canal; el RLS ya limita los eventos a las cuentas del usuario.
 */
export function useBoard(
  accountId: string | null | undefined,
  options: FetchBoardOptions = {},
): UseBoardResult {
  const [board, setBoard] = useState<BoardResult>(() => emptyBoard());
  const [loading, setLoading] = useState<boolean>(!!accountId);
  const [error, setError] = useState<string | null>(null);

  const includeClosed = !!options.includeClosed;
  const limit = options.limit;

  // Evita que una lectura lenta pise a una más nueva (o a un desmontaje).
  const requestSeq = useRef(0);

  const load = useCallback(async () => {
    if (!accountId) return;
    const seq = ++requestSeq.current;
    try {
      const result = await fetchBoard(createClient(), accountId, {
        includeClosed,
        limit,
      });
      if (seq !== requestSeq.current) return;
      setBoard(result);
      setError(null);
    } catch (err) {
      if (seq !== requestSeq.current) return;
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (seq === requestSeq.current) setLoading(false);
    }
  }, [accountId, includeClosed, limit]);

  useEffect(() => {
    if (!accountId) return;

    const supabase = createClient();
    let timer: ReturnType<typeof setTimeout> | null = null;
    const scheduleRefresh = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        void load();
      }, BOARD_REFRESH_DEBOUNCE_MS);
    };

    // Carga inicial.
    void load();

    const channel = supabase
      .channel(`board-realtime-${accountId}`)
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "conversations",
          filter: `account_id=eq.${accountId}`,
        },
        scheduleRefresh,
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "messages" },
        scheduleRefresh,
      )
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "conversation_appointments",
          filter: `account_id=eq.${accountId}`,
        },
        scheduleRefresh,
      )
      .subscribe();

    return () => {
      if (timer) clearTimeout(timer);
      requestSeq.current++; // descarta lecturas en vuelo
      supabase.removeChannel(channel);
    };
  }, [accountId, load]);

  return { ...board, loading, error, refresh: load };
}
