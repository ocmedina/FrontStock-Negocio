import type { Json } from "@/lib/database.types";

export function toOfflineJson(value: unknown): Json {
  const serialized = JSON.stringify(value);
  if (serialized === undefined) {
    throw new Error("La operación contiene datos que no se pueden guardar offline.");
  }
  return JSON.parse(serialized) as Json;
}

export type OfflineOperationType =
  | "sale"
  | "order"
  | "product_create"
  | "product_update"
  | "delivery_confirm"
  | "delivery_failed";
export type OfflineOperationStatus = "pending" | "syncing" | "needs_review";

export type OfflineOperation = {
  id: string;
  userId: string;
  branchId: number | null;
  type: OfflineOperationType;
  payload: Json;
  status: OfflineOperationStatus;
  createdAt: string;
  updatedAt: string;
  attempts: number;
  lastError?: string;
};

type SnapshotRecord = {
  key: string;
  userId: string;
  value: unknown;
  updatedAt: string;
};

const DATABASE_NAME = "frontstock-offline";
const DATABASE_VERSION = 1;
const SNAPSHOTS_STORE = "snapshots";
const OUTBOX_STORE = "outbox";

let databasePromise: Promise<IDBDatabase> | null = null;

function openDatabase(): Promise<IDBDatabase> {
  if (typeof indexedDB === "undefined") {
    return Promise.reject(new Error("El almacenamiento offline no está disponible en este navegador."));
  }

  if (!databasePromise) {
    databasePromise = new Promise((resolve, reject) => {
      const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
      request.onupgradeneeded = () => {
        const database = request.result;
        if (!database.objectStoreNames.contains(SNAPSHOTS_STORE)) {
          database.createObjectStore(SNAPSHOTS_STORE, { keyPath: "key" });
        }
        if (!database.objectStoreNames.contains(OUTBOX_STORE)) {
          const store = database.createObjectStore(OUTBOX_STORE, { keyPath: "id" });
          store.createIndex("userId", "userId", { unique: false });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => {
        databasePromise = null;
        reject(request.error ?? new Error("No se pudo abrir el almacenamiento offline."));
      };
      request.onblocked = () => {
        databasePromise = null;
        reject(new Error("Cerrá otras pestañas de FrontStock para actualizar el almacenamiento offline."));
      };
    });
  }

  return databasePromise;
}

function snapshotKey(userId: string, key: string): string {
  return `${userId}:${key}`;
}

export async function saveOfflineSnapshot<T>(userId: string, key: string, value: T): Promise<void> {
  const database = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const transaction = database.transaction(SNAPSHOTS_STORE, "readwrite");
    transaction.objectStore(SNAPSHOTS_STORE).put({
      key: snapshotKey(userId, key),
      userId,
      value,
      updatedAt: new Date().toISOString(),
    } satisfies SnapshotRecord);
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error ?? new Error("No se pudo guardar la copia offline."));
    transaction.onabort = () => reject(transaction.error ?? new Error("Se canceló el guardado offline."));
  });
}

export async function cacheOfflineSnapshot<T>(userId: string, key: string, value: T): Promise<void> {
  try {
    await saveOfflineSnapshot(userId, key, value);
  } catch (error) {
    console.error(`[offlineStorage] No se pudo actualizar la copia local "${key}":`, error);
  }
}

export async function loadOfflineSnapshot<T>(userId: string, key: string): Promise<T | null> {
  const database = await openDatabase();
  return new Promise<T | null>((resolve, reject) => {
    const request = database
      .transaction(SNAPSHOTS_STORE, "readonly")
      .objectStore(SNAPSHOTS_STORE)
      .get(snapshotKey(userId, key));
    request.onsuccess = () => {
      const record = request.result as SnapshotRecord | undefined;
      resolve(record ? (record.value as T) : null);
    };
    request.onerror = () => reject(request.error ?? new Error("No se pudo leer la copia offline."));
  });
}

export async function enqueueOfflineOperation(
  userId: string,
  branchId: number | null,
  type: OfflineOperationType,
  payload: Json,
  id = crypto.randomUUID()
): Promise<OfflineOperation> {
  const database = await openDatabase();
  const now = new Date().toISOString();
  const operation: OfflineOperation = {
    id,
    userId,
    branchId,
    type,
    payload,
    status: "pending",
    createdAt: now,
    updatedAt: now,
    attempts: 0,
  };

  await new Promise<void>((resolve, reject) => {
    const transaction = database.transaction(OUTBOX_STORE, "readwrite");
    transaction.objectStore(OUTBOX_STORE).add(operation);
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error ?? new Error("No se pudo guardar la operación pendiente."));
    transaction.onabort = () => reject(transaction.error ?? new Error("Se canceló el guardado de la operación."));
  });
  window.dispatchEvent(new Event("frontstock:outbox-updated"));
  return operation;
}

export async function listOfflineOperations(userId: string): Promise<OfflineOperation[]> {
  const database = await openDatabase();
  return new Promise<OfflineOperation[]>((resolve, reject) => {
    const request = database
      .transaction(OUTBOX_STORE, "readonly")
      .objectStore(OUTBOX_STORE)
      .index("userId")
      .getAll(userId);
    request.onsuccess = () => {
      const operations = (request.result as OfflineOperation[]).sort((a, b) =>
        a.createdAt.localeCompare(b.createdAt)
      );
      resolve(operations);
    };
    request.onerror = () => reject(request.error ?? new Error("No se pudo leer la cola offline."));
  });
}

export async function claimNextOfflineOperation(userId: string): Promise<OfflineOperation | null> {
  const database = await openDatabase();
  return new Promise<OfflineOperation | null>((resolve, reject) => {
    let claimed: OfflineOperation | null = null;
    const transaction = database.transaction(OUTBOX_STORE, "readwrite");
    const store = transaction.objectStore(OUTBOX_STORE);
    const request = store.index("userId").getAll(IDBKeyRange.only(userId));
    request.onsuccess = () => {
      const operations = (request.result as OfflineOperation[]).sort((a, b) =>
        a.createdAt.localeCompare(b.createdAt)
      );
      const operation = operations[0];
      if (!operation || operation.status === "needs_review") return;
      const staleSync = operation.status === "syncing" &&
        Date.now() - new Date(operation.updatedAt).getTime() > 60_000;
      if (operation.status !== "pending" && !staleSync) return;
      claimed = {
        ...operation,
        status: "syncing",
        attempts: operation.attempts + 1,
        lastError: undefined,
        updatedAt: new Date().toISOString(),
      };
      store.put(claimed);
    };
    transaction.oncomplete = () => resolve(claimed);
    transaction.onerror = () => reject(transaction.error ?? new Error("No se pudo reservar la operación offline."));
    transaction.onabort = () => reject(transaction.error ?? new Error("Se canceló la reserva de la operación offline."));
  });
}

export async function updateOfflineOperation(
  id: string,
  updates: Partial<Pick<OfflineOperation, "status" | "attempts" | "lastError">>
): Promise<void> {
  const database = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const transaction = database.transaction(OUTBOX_STORE, "readwrite");
    const store = transaction.objectStore(OUTBOX_STORE);
    const request = store.get(id);
    request.onsuccess = () => {
      const operation = request.result as OfflineOperation | undefined;
      if (operation) {
        store.put({ ...operation, ...updates, updatedAt: new Date().toISOString() });
      }
    };
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error ?? new Error("No se pudo actualizar la operación offline."));
    transaction.onabort = () => reject(transaction.error ?? new Error("Se canceló la actualización offline."));
  });
  window.dispatchEvent(new Event("frontstock:outbox-updated"));
}

export async function deleteOfflineOperation(id: string): Promise<void> {
  const database = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const transaction = database.transaction(OUTBOX_STORE, "readwrite");
    transaction.objectStore(OUTBOX_STORE).delete(id);
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error ?? new Error("No se pudo eliminar la operación sincronizada."));
    transaction.onabort = () => reject(transaction.error ?? new Error("Se canceló la eliminación offline."));
  });
  window.dispatchEvent(new Event("frontstock:outbox-updated"));
}
