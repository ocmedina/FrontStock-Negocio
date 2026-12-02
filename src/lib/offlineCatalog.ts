import { supabase } from "@/lib/supabaseClient";
import type { Database } from "@/lib/database.types";
import { cacheOfflineSnapshot, loadOfflineSnapshot } from "@/lib/offlineStorage";

type Product = Database["public"]["Tables"]["products"]["Row"];
export type BranchProduct = Product & { stock: number; loose_stock_grams: number };

function isNetworkError(error: unknown): boolean {
  if (typeof navigator !== "undefined" && !navigator.onLine) return true;
  if (error instanceof TypeError) return true;
  if (!error || typeof error !== "object") return false;
  const candidate = error as { message?: string; status?: number };
  return candidate.status === 0 || /failed to fetch|network|fetch failed|load failed/i.test(candidate.message ?? "");
}

async function getCachedProducts(userId: string, branchId: number): Promise<BranchProduct[] | null> {
  try {
    return await loadOfflineSnapshot<BranchProduct[]>(userId, `branchProducts:${branchId}`);
  } catch (error) {
    console.error("[offlineCatalog] No se pudo leer el catálogo guardado:", error);
    return null;
  }
}

export async function loadBranchProducts(branchId: number): Promise<BranchProduct[]> {
  const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
  if (sessionError) throw sessionError;
  const userId = sessionData.session?.user.id;
  if (!userId) throw new Error("Iniciá sesión para acceder al catálogo.");

  if (!navigator.onLine) {
    const cached = await getCachedProducts(userId, branchId);
    if (cached) return cached;
    throw new Error("No hay un catálogo offline preparado para esta sucursal. Conectate y seleccioná “Preparar offline”.");
  }

  try {
    const allProducts: Product[] = [];
    const pageSize = 1000;
    for (let offset = 0; ; offset += pageSize) {
      const { data, error } = await supabase
        .from("products")
        .select("*")
        .eq("is_active", true)
        .order("name")
        .range(offset, offset + pageSize - 1);
      if (error) throw error;
      allProducts.push(...(data ?? []));
      if (!data || data.length < pageSize) break;
    }

    const stockRows: Array<{
      product_id: string;
      stock: number | null;
      loose_stock_grams: number | null;
    }> = [];
    for (let offset = 0; ; offset += pageSize) {
      const { data, error } = await (supabase as any)
        .from("branch_stock")
        .select("product_id, stock, loose_stock_grams")
        .eq("branch_id", branchId)
        .range(offset, offset + pageSize - 1);
      if (error) throw error;
      stockRows.push(...(data ?? []));
      if (!data || data.length < pageSize) break;
    }

    const stockByProduct = new Map(
      stockRows.map((row) => [
        row.product_id,
        {
          stock: Number(row.stock ?? 0),
          loose_stock_grams: Number(row.loose_stock_grams ?? 0),
        },
      ])
    );
    const branchProducts = allProducts.map((product) => ({
      ...product,
      stock: stockByProduct.get(product.id)?.stock ?? 0,
      loose_stock_grams: stockByProduct.get(product.id)?.loose_stock_grams ?? 0,
    }));
    await cacheOfflineSnapshot(userId, `branchProducts:${branchId}`, branchProducts);
    const allCachedStocks = await loadOfflineSnapshot<
      Array<{
        branch_id: number;
        product_id: string;
        stock: number | null;
        loose_stock_grams?: number | null;
      }>
    >(userId, "branchStocks");
    const mergedStocks = [
      ...(allCachedStocks ?? []).filter((row) => Number(row.branch_id) !== branchId),
      ...stockRows.map((row) => ({ ...row, branch_id: branchId })),
    ];
    await cacheOfflineSnapshot(userId, "branchStocks", mergedStocks);
    return branchProducts;
  } catch (error) {
    if (isNetworkError(error)) {
      const cached = await getCachedProducts(userId, branchId);
      if (cached) return cached;
    }
    throw error;
  }
}
