"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import toast from "react-hot-toast";
import { FaCloudDownloadAlt, FaSyncAlt, FaWifi, FaExclamationTriangle } from "react-icons/fa";
import { supabase } from "@/lib/supabaseClient";
import { useBranch } from "@/contexts/BranchContext";
import { useRegister } from "@/contexts/RegisterContext";
import {
  listOfflineOperations,
  saveOfflineSnapshot,
  updateOfflineOperation,
  type OfflineOperation,
} from "@/lib/offlineStorage";
import { syncOfflineOperations } from "@/lib/offlineSync";

async function loadAllProducts() {
  const products: Record<string, unknown>[] = [];
  const pageSize = 1000;
  for (let offset = 0; ; offset += pageSize) {
    const { data, error } = await supabase
      .from("products")
      .select("*")
      .range(offset, offset + pageSize - 1);
    if (error) throw error;
    products.push(...(data ?? []) as unknown as Record<string, unknown>[]);
    if (!data || data.length < pageSize) return products;
  }
}

async function loadAllCustomers() {
  const customers: Record<string, unknown>[] = [];
  const pageSize = 1000;
  for (let offset = 0; ; offset += pageSize) {
    const { data, error } = await supabase
      .from("customers")
      .select("*")
      .eq("is_active", true)
      .order("full_name")
      .range(offset, offset + pageSize - 1);
    if (error) throw error;
    customers.push(...(data ?? []) as unknown as Record<string, unknown>[]);
    if (!data || data.length < pageSize) return customers;
  }
}

async function loadAllBranchStocks() {
  const stockRows: Array<{ branch_id: number; product_id: string; stock: number | null }> = [];
  const pageSize = 1000;
  for (let offset = 0; ; offset += pageSize) {
    const { data, error } = await (supabase as any)
      .from("branch_stock")
      .select("branch_id, product_id, stock")
      .range(offset, offset + pageSize - 1);
    if (error) throw error;
    stockRows.push(...(data ?? []));
    if (!data || data.length < pageSize) return stockRows;
  }
}

export default function OfflineSyncStatus() {
  const { activeBranch } = useBranch();
  const { registers, isLoading: isLoadingRegisters } = useRegister();
  const [userId, setUserId] = useState<string | null>(null);
  const [isOnline, setIsOnline] = useState(true);
  const [isOpen, setIsOpen] = useState(false);
  const [isPreparing, setIsPreparing] = useState(false);
  const [isSyncing, setIsSyncing] = useState(false);
  const [operations, setOperations] = useState<OfflineOperation[]>([]);
  const isSyncingRef = useRef(false);
  const isPreparingRef = useRef(false);
  const preparationAttemptRef = useRef<string | null>(null);

  const refreshOperations = useCallback(async () => {
    if (!userId) {
      setOperations([]);
      return;
    }
    try {
      setOperations(await listOfflineOperations(userId));
    } catch (error) {
      console.error("[OfflineSyncStatus] No se pudo leer la cola offline:", error);
      toast.error("No se pudo leer la cola de operaciones offline.");
    }
  }, [userId]);

  const sync = useCallback(async () => {
    if (!userId || !navigator.onLine || isSyncingRef.current) return;
    isSyncingRef.current = true;
    setIsSyncing(true);
    try {
      await syncOfflineOperations(userId);
      await refreshOperations();
    } catch (error) {
      console.error("[OfflineSyncStatus] No se pudieron sincronizar operaciones:", error);
      toast.error("No se pudo procesar la cola offline. Tus operaciones siguen guardadas en este dispositivo.");
    } finally {
      isSyncingRef.current = false;
      setIsSyncing(false);
    }
  }, [refreshOperations, userId]);

  useEffect(() => {
    setIsOnline(navigator.onLine);
    void supabase.auth.getSession().then(({ data, error }) => {
      if (error) {
        console.error("[OfflineSyncStatus] No se pudo recuperar la sesión:", error);
        return;
      }
      setUserId(data.session?.user.id ?? null);
    });

    const onOnline = () => {
      setIsOnline(true);
      preparationAttemptRef.current = null;
      void sync();
    };
    const onOffline = () => setIsOnline(false);
    const onOutboxUpdated = () => void refreshOperations();
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    window.addEventListener("frontstock:outbox-updated", onOutboxUpdated);
    const { data: authListener } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === "SIGNED_OUT") {
        navigator.serviceWorker?.controller?.postMessage({ type: "CLEAR_AUTHENTICATED_PAGES" });
        preparationAttemptRef.current = null;
        setUserId(null);
      } else if (session?.user) {
        if (session.user.id !== userId) preparationAttemptRef.current = null;
        setUserId(session.user.id);
      }
    });
    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
      window.removeEventListener("frontstock:outbox-updated", onOutboxUpdated);
      authListener.subscription.unsubscribe();
    };
  }, [refreshOperations, sync, userId]);

  useEffect(() => {
    if (userId) {
      void refreshOperations();
      if (navigator.onLine) void sync();
    }
  }, [refreshOperations, sync, userId]);

  const counts = useMemo(() => ({
    pending: operations.filter((operation) => operation.status !== "needs_review").length,
    review: operations.filter((operation) => operation.status === "needs_review").length,
  }), [operations]);

  const prepareOffline = useCallback(async () => {
    if (isPreparingRef.current) return;
    if (!userId || !activeBranch) {
      toast.error("Iniciá sesión y seleccioná una sucursal antes de preparar el modo offline.");
      return;
    }
    if (!navigator.onLine) {
      toast.error("Necesitás conexión para descargar los datos offline.");
      return;
    }

    isPreparingRef.current = true;
    setIsPreparing(true);
    try {
      const today = new Date().toLocaleDateString("en-CA", {
        timeZone: "America/Argentina/Buenos_Aires",
      });
      const [year, month, day] = today.split("-").map(Number);
      const nextDay = new Date(Date.UTC(year, month - 1, day + 1)).toISOString().slice(0, 10);
      const deliveryOrders: Record<string, unknown>[] = [];
      for (let offset = 0; ; offset += 1000) {
        const { data, error } = await (supabase as any)
          .from("orders")
          .select("id, total_amount, status, created_at, scheduled_delivery_date, customer_id, profile_id, amount_paid, amount_pending, payment_method, delivery_failure_reason, delivery_failure_notes, customers(full_name, address, reference)")
          .eq("branch_id", activeBranch.id)
          .gte("scheduled_delivery_date", today)
          .lt("scheduled_delivery_date", nextDay)
          .order("created_at", { ascending: false })
          .range(offset, offset + 999);
        if (error) throw error;
        deliveryOrders.push(...(data ?? []) as Record<string, unknown>[]);
        if (!data || data.length < 1000) break;
      }

      const [
        products,
        customers,
        suppliersResult,
        branchesResult,
        profileResult,
        stockResult,
        brandsResult,
        categoriesResult,
        voucherTypesResult,
        taxRatesResult,
        settingsResult,
        ordersResult,
        salesResult,
      ] = await Promise.all([
        loadAllProducts(),
        loadAllCustomers(),
        supabase.from("suppliers").select("*").eq("is_active", true).order("name"),
        (supabase as any).from("branches").select("id, name, description, is_active, logo_url").eq("is_active", true).order("id"),
        supabase.from("profiles").select("branch_id, role").eq("id", userId).single(),
        loadAllBranchStocks(),
        supabase.from("brands").select("id, name").order("name"),
        supabase.from("categories").select("id, name").order("name"),
        (supabase as any).from("voucher_types").select("*").order("name"),
        (supabase as any).from("tax_rates").select("*").order("rate", { ascending: false }),
        supabase.from("settings").select("key, value"),
        supabase.from("orders").select("customer_id, amount_pending, status").gt("amount_pending", 0).neq("status", "cancelado"),
        (supabase as any).from("sales").select("customer_id, amount_pending, is_cancelled").gt("amount_pending", 0),
      ]);

      const resultsWithErrors = [
        ["proveedores", suppliersResult],
        ["sucursales", branchesResult],
        ["perfil", profileResult],
        ["marcas", brandsResult],
        ["categorías", categoriesResult],
        ["comprobantes", voucherTypesResult],
        ["alícuotas", taxRatesResult],
        ["configuración", settingsResult],
        ["deuda de pedidos", ordersResult],
        ["deuda de ventas", salesResult],
      ] as const;
      const failed = resultsWithErrors.find(([, result]) => result.error);
      if (failed) throw new Error(`No se pudo descargar ${failed[0]}: ${failed[1].error?.message}`);

      const branches = (branchesResult.data ?? []) as Array<{ id: number; [key: string]: unknown }>;
      const stockRows = stockResult;
      const debtByCustomer = new Map<string, number>();
      const addDebt = (customerId: string | null, amount: number | null) => {
        if (customerId) debtByCustomer.set(customerId, (debtByCustomer.get(customerId) ?? 0) + Number(amount ?? 0));
      };
      for (const row of ordersResult.data ?? []) addDebt(row.customer_id, row.amount_pending);
      for (const row of (salesResult.data ?? []) as Array<{ customer_id: string | null; amount_pending: number | null; is_cancelled: boolean | null }>) {
        if (!row.is_cancelled) addDebt(row.customer_id, row.amount_pending);
      }

      const customersWithDebt = customers.map((customer) => ({
        ...customer,
        debt: debtByCustomer.get(String(customer.id)) ?? 0,
      }));
      const productRowsByBranch = new Map<number, Record<string, unknown>[]>();
      for (const branch of branches) {
        const stockByProduct = new Map(
          stockRows
            .filter((row) => Number(row.branch_id) === Number(branch.id))
            .map((row) => [row.product_id, Number(row.stock ?? 0)])
        );
        productRowsByBranch.set(
          Number(branch.id),
          products
            .filter((product) => product.is_active !== false)
            .map((product) => ({
              ...product,
              stock: stockByProduct.get(String(product.id)) ?? 0,
            }))
        );
      }

      const stores: Array<[string, unknown]> = [
        ["branches", branches],
        ["profile", profileResult.data],
        ["customers", customersWithDebt],
        ["suppliers", suppliersResult.data ?? []],
        ["products", products],
        ["productFormData", {
          brands: brandsResult.data ?? [],
          categories: categoriesResult.data ?? [],
          products: products.map(({ id, name }) => ({ id, name })),
        }],
        ["branchStocks", stockRows],
        [`registers:${activeBranch.id}`, registers],
        [`deliveryOrders:${activeBranch.id}:${today}`, deliveryOrders],
        ["voucherTypes", voucherTypesResult.data ?? []],
        ["taxRates", taxRatesResult.data ?? []],
        ["companySettings", Object.fromEntries(
          (settingsResult.data ?? [])
            .filter((row) => row.key.startsWith("business_"))
            .map((row) => [row.key, row.value || ""])
        )],
      ];
      for (const branch of branches) {
        stores.push([`branchProducts:${branch.id}`, productRowsByBranch.get(Number(branch.id)) ?? []]);
      }
      for (const [key, value] of stores) await saveOfflineSnapshot(userId, key, value);

      const debtOrders: Record<string, unknown>[] = [];
      for (let offset = 0; ; offset += 1000) {
        const { data, error } = await (supabase as any)
          .from("orders")
          .select("id, customer_id, created_at, amount_pending")
          .eq("branch_id", activeBranch.id)
          .neq("status", "cancelado")
          .gt("amount_pending", 0)
          .order("created_at", { ascending: true })
          .range(offset, offset + 999);
        if (error) throw error;
        debtOrders.push(...(data ?? []) as Record<string, unknown>[]);
        if (!data || data.length < 1000) break;
      }
      await saveOfflineSnapshot(userId, `deliveryDebtOrders:${activeBranch.id}`, debtOrders);

      if (!("caches" in window)) throw new Error("Este navegador no permite preparar pantallas offline.");
      let routesCached = 0;
      try {
        const cache = await caches.open("frontstock-shell-v1");
        for (const path of [
          "/dashboard/ventas/nueva",
          "/dashboard/pedidos/nuevo",
          "/dashboard/products",
          "/dashboard/products/new",
          "/reparto",
        ]) {
          const response = await fetch(path, { credentials: "same-origin" });
          const responsePath = new URL(response.url).pathname;
          if (response.ok && (responsePath.startsWith("/dashboard/") || responsePath.startsWith("/reparto"))) {
            const html = await response.clone().text();
            await cache.put(path, response);
            routesCached += 1;
            const assetUrls = new Set(
              Array.from(html.matchAll(/(?:src|href)=["']([^"']+)["']/g))
                .map((match) => new URL(match[1], window.location.origin))
                .filter((url) => url.origin === window.location.origin && url.pathname.startsWith("/_next/static/"))
                .map((url) => url.href)
            );
            await Promise.all(Array.from(assetUrls).map(async (assetUrl) => {
              const assetResponse = await fetch(assetUrl, { credentials: "same-origin" });
              if (assetResponse.ok) await cache.put(assetUrl, assetResponse);
            }));
          }
        }
      } catch (cacheError) {
        console.error("[OfflineSyncStatus] No se pudieron guardar las pantallas offline:", cacheError);
      }

      window.dispatchEvent(new Event("frontstock:offline-cache-updated"));
      if (routesCached < 5) {
        toast.error(`Datos preparados (${products.length} productos, ${customers.length} clientes), pero solo ${routesCached}/5 pantallas quedaron guardadas offline.`);
      } else {
        toast.success(`${products.length} productos, ${customers.length} clientes y las pantallas principales quedaron preparados offline.`);
      }
    } catch (error) {
      console.error("[OfflineSyncStatus] Error al preparar datos offline:", error);
      toast.error(error instanceof Error ? error.message : "No se pudieron preparar los datos offline.");
    } finally {
      isPreparingRef.current = false;
      setIsPreparing(false);
    }
  }, [activeBranch, registers, userId]);

  useEffect(() => {
    if (!userId || !activeBranch || !isOnline || isLoadingRegisters || isPreparing) return;
    const preparationKey = `${userId}:${activeBranch.id}`;
    if (preparationAttemptRef.current === preparationKey) return;
    preparationAttemptRef.current = preparationKey;
    void prepareOffline();
  }, [activeBranch, isLoadingRegisters, isOnline, isPreparing, prepareOffline, userId]);

  const retryOperation = async (operation: OfflineOperation) => {
    await updateOfflineOperation(operation.id, { status: "pending", lastError: undefined });
    await sync();
  };

  if (!userId) return null;

  return (
    <div className="fixed bottom-[calc(5.5rem_+_env(safe-area-inset-bottom))] left-3 z-[80] max-w-[min(calc(100vw_-_1.5rem),420px)] lg:bottom-4 lg:left-4">
      <button
        type="button"
        onClick={() => setIsOpen((open) => !open)}
        className={`flex items-center gap-2 rounded-full border p-3 text-sm font-bold shadow-lg sm:px-4 sm:py-2.5 ${
          isOnline
            ? "border-emerald-200 bg-white text-emerald-800 dark:border-emerald-800 dark:bg-slate-900 dark:text-emerald-300"
            : "border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-700 dark:bg-slate-900 dark:text-amber-300"
        }`}
        aria-expanded={isOpen}
        aria-label={isOnline ? "Conectado. Abrir opciones del modo offline" : "Sin conexión. Abrir opciones del modo offline"}
      >
        {isOnline ? <FaWifi aria-hidden="true" /> : <FaExclamationTriangle aria-hidden="true" />}
        <span className="hidden sm:inline">{isOnline ? "Conectado" : "Sin conexión"}</span>
        {(counts.pending + counts.review) > 0 && (
          <span className="rounded-full bg-indigo-600 px-2 py-0.5 text-xs text-white">
            {counts.pending + counts.review}
          </span>
        )}
      </button>

      {isOpen && (
        <section className="mb-2 max-h-[calc(100dvh_-_8rem_-_env(safe-area-inset-bottom))] overflow-y-auto rounded-2xl border border-slate-200 bg-white p-4 shadow-2xl dark:border-slate-700 dark:bg-slate-900 lg:max-h-[80vh]">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 className="font-bold text-slate-900 dark:text-white">Modo offline</h2>
              <p className="mt-1 text-xs text-slate-600 dark:text-slate-300">
                Las operaciones pendientes se confirman recién después de validarse en el servidor.
              </p>
            </div>
            <button type="button" onClick={() => setIsOpen(false)} className="text-slate-500" aria-label="Cerrar panel">×</button>
          </div>

          <div className="mt-3 grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => void prepareOffline()}
              disabled={isPreparing || !isOnline || !activeBranch}
              className="flex items-center justify-center gap-2 rounded-lg bg-indigo-600 px-3 py-2 text-xs font-bold text-white disabled:opacity-50"
            >
              <FaCloudDownloadAlt aria-hidden="true" />
              {isPreparing ? "Preparando..." : "Preparar offline"}
            </button>
            <button
              type="button"
              onClick={() => void sync()}
              disabled={isSyncing || !isOnline || counts.pending === 0}
              className="flex items-center justify-center gap-2 rounded-lg border border-slate-300 px-3 py-2 text-xs font-bold text-slate-700 disabled:opacity-50 dark:border-slate-600 dark:text-slate-200"
            >
              <FaSyncAlt aria-hidden="true" className={isSyncing ? "animate-spin" : ""} />
              {isSyncing ? "Sincronizando..." : "Sincronizar"}
            </button>
          </div>

          {operations.length > 0 && (
            <ul className="mt-3 max-h-56 space-y-2 overflow-y-auto border-t border-slate-200 pt-3 dark:border-slate-700">
              {operations.map((operation) => (
                <li key={operation.id} className="rounded-lg bg-slate-50 p-2 text-xs dark:bg-slate-800">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-bold text-slate-800 dark:text-slate-100">
                      {{
                        sale: "Venta",
                        order: "Pedido",
                        product_create: "Producto nuevo",
                        product_update: "Edición de producto",
                        delivery_confirm: "Entrega y cobro",
                        delivery_failed: "Entrega fallida",
                      }[operation.type]}
                    </span>
                    <span className={operation.status === "needs_review" ? "font-bold text-rose-700 dark:text-rose-300" : "text-amber-700 dark:text-amber-300"}>
                      {operation.status === "needs_review" ? "Requiere revisión" : operation.status === "syncing" ? "Sincronizando" : "Pendiente"}
                    </span>
                  </div>
                  {operation.lastError && (
                    <p className="mt-1 break-words text-slate-600 dark:text-slate-300">{operation.lastError}</p>
                  )}
                  {operation.status === "needs_review" && (
                    <button
                      type="button"
                      onClick={() => void retryOperation(operation)}
                      disabled={!isOnline || isSyncing}
                      className="mt-2 font-bold text-indigo-700 underline disabled:opacity-50 dark:text-indigo-300"
                    >
                      Reintentar tras revisar
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
          {counts.review > 0 && (
            <p className="mt-2 text-xs font-semibold text-rose-700 dark:text-rose-300">
              Hay conflictos que requieren revisión; no se descartó ninguna operación.
            </p>
          )}
        </section>
      )}
    </div>
  );
}
