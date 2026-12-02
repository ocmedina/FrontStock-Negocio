import { supabase } from "@/lib/supabaseClient";
import type { Json } from "@/lib/database.types";
import {
  claimNextOfflineOperation,
  deleteOfflineOperation,
  updateOfflineOperation,
  type OfflineOperation,
} from "@/lib/offlineStorage";

export function isNetworkFailure(error: unknown): boolean {
  if (typeof navigator !== "undefined" && !navigator.onLine) return true;
  if (error instanceof TypeError) return true;
  if (!error || typeof error !== "object") return false;

  const candidate = error as { message?: string; status?: number };
  return candidate.status === 0 || /failed to fetch|network|fetch failed|load failed/i.test(candidate.message ?? "");
}

function readableSyncError(error: unknown): string {
  if (!error || typeof error !== "object") return "Error desconocido al sincronizar.";
  const candidate = error as { code?: string; message?: string; details?: string; hint?: string };
  if (candidate.code === "PGRST202" || /sync_offline_operation.*not found|could not find the function/i.test(candidate.message ?? "")) {
    return "Falta aplicar sql/11_offline_sync.sql en la base de datos antes de sincronizar.";
  }
  return [
    candidate.message,
    candidate.details,
    candidate.hint ? `Sugerencia: ${candidate.hint}` : null,
  ].filter(Boolean).join(" — ") || "Error desconocido al sincronizar.";
}

export async function submitOfflineOperation(
  operation: Omit<OfflineOperation, "createdAt" | "updatedAt" | "status" | "attempts">,
  forceQueue = false
): Promise<{ queued: boolean; data?: unknown }> {
  if (forceQueue || (typeof navigator !== "undefined" && !navigator.onLine)) {
    await import("@/lib/offlineStorage").then(({ enqueueOfflineOperation }) =>
      enqueueOfflineOperation(operation.userId, operation.branchId, operation.type, operation.payload, operation.id)
    );
    return { queued: true };
  }

  const { data, error } = await supabase.rpc("sync_offline_operation", {
    p_request_id: operation.id,
    p_operation_type: operation.type,
    p_payload: operation.payload as Json,
  });
  if (!error) return { queued: false, data };

  if (!isNetworkFailure(error) && readableSyncError(error).startsWith("Falta aplicar")) {
    throw new Error(readableSyncError(error));
  }

  if (isNetworkFailure(error)) {
    const { enqueueOfflineOperation } = await import("@/lib/offlineStorage");
    await enqueueOfflineOperation(
      operation.userId,
      operation.branchId,
      operation.type,
      operation.payload,
      operation.id
    );
    return { queued: true };
  }

  throw new Error(readableSyncError(error));
}

export async function syncOfflineOperations(userId: string): Promise<void> {
  if (typeof navigator !== "undefined" && !navigator.onLine) return;

  while (navigator.onLine) {
    const operation = await claimNextOfflineOperation(userId);
    if (!operation) return;

    try {
      const { error } = await supabase.rpc("sync_offline_operation", {
        p_request_id: operation.id,
        p_operation_type: operation.type,
        p_payload: operation.payload as Json,
      });

      if (!error) {
        await deleteOfflineOperation(operation.id);
        window.dispatchEvent(new Event("frontstock:offline-synced"));
        continue;
      }

      await updateOfflineOperation(operation.id, {
        status: isNetworkFailure(error) ? "pending" : "needs_review",
        lastError: readableSyncError(error),
      });
      if (isNetworkFailure(error)) return;
    } catch (error) {
      const networkFailure = isNetworkFailure(error);
      await updateOfflineOperation(operation.id, {
        status: networkFailure ? "pending" : "needs_review",
        lastError: readableSyncError(error),
      });
      return;
    }
  }
}
