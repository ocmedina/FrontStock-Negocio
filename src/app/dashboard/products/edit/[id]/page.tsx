"use client";

import { useState, useEffect } from "react";
import { supabase } from "@/lib/supabaseClient";
import { useRouter, useParams } from "next/navigation";
import Link from "next/link";
import { Database } from "@/lib/database.types";
import {
  FaBarcode,
  FaTag,
  FaDollarSign,
  FaCubes,
  FaSave,
  FaEdit,
  FaStoreAlt,
  FaWarehouse,
  FaLayerGroup,
  FaArrowLeft,
  FaGift,
} from "react-icons/fa";
import toast from "react-hot-toast";
import { useBranch } from "@/contexts/BranchContext";
import { loadOfflineSnapshot, saveOfflineSnapshot } from "@/lib/offlineStorage";
import { submitOfflineOperation } from "@/lib/offlineSync";
import type { BranchProduct } from "@/lib/offlineCatalog";

type Product = Database["public"]["Tables"]["products"]["Row"];

export default function EditProductPage() {
  const router = useRouter();
  const params = useParams();
  const id = params.id as string;

  const [product, setProduct] = useState<Product | null>(null);

  const { activeBranch } = useBranch();
  const [branches, setBranches] = useState<Array<{ id: number; name: string }>>([]);
  const [branchStocks, setBranchStocks] = useState<Record<number, number>>({});
  const [initialBranchStocks, setInitialBranchStocks] = useState<Record<number, number>>({});
  const [branchLooseStocks, setBranchLooseStocks] = useState<Record<number, number>>({});
  const [initialBranchLooseStocks, setInitialBranchLooseStocks] = useState<Record<number, number>>({});

  const [sku, setSku] = useState("");
  const [name, setName] = useState("");
  const [costPrice, setCostPrice] = useState("");
  const [priceMinorista, setPriceMinorista] = useState("");
  const [priceMayorista, setPriceMayorista] = useState("");
  const [sellsByWeight, setSellsByWeight] = useState(false);
  const [bagWeightKg, setBagWeightKg] = useState("");
  const [bulkPriceMinorista, setBulkPriceMinorista] = useState("");
  const [bulkPriceMayorista, setBulkPriceMayorista] = useState("");
  const [stock, setStock] = useState("");
  const [brands, setBrands] = useState<Array<{ id: number; name: string }>>([]);
  const [categories, setCategories] = useState<Array<{ id: number; name: string }>>([]);
  const [selectedBrand, setSelectedBrand] = useState("");
  const [selectedCategory, setSelectedCategory] = useState("");

  // Promoción por cantidad
  const [promoEnabled, setPromoEnabled] = useState(false);
  const [promoBuyQty, setPromoBuyQty] = useState("10");
  const [promoGiftQty, setPromoGiftQty] = useState("1");
  const [promoGiftProductId, setPromoGiftProductId] = useState("same");
  const [productList, setProductList] = useState<{ id: string; name: string }[]>([]);

  useEffect(() => {
    const fetchData = async () => {
      try {
        const { data: { session }, error: sessionError } = await supabase.auth.getSession();
        if (sessionError) throw sessionError;
        const userId = session?.user.id;
        if (!navigator.onLine) {
          if (!userId) throw new Error("No hay sesión para cargar los datos offline.");
          const cached = await loadOfflineSnapshot<{
            brands: { id: number; name: string }[];
            categories: { id: number; name: string }[];
            products: { id: string; name: string }[];
          }>(userId, "productFormData");
          if (!cached) throw new Error("No hay datos de productos preparados para trabajar offline.");
          setBrands(cached.brands);
          setCategories(cached.categories);
          setProductList(cached.products);
          return;
        }

        const [brandsResult, categoriesResult, productsResult] = await Promise.all([
          supabase.from("brands").select("*").order("name"),
          supabase.from("categories").select("*").order("name"),
          supabase.from("products").select("id, name").order("name"),
        ]);
        if (brandsResult.error) throw brandsResult.error;
        if (categoriesResult.error) throw categoriesResult.error;
        if (productsResult.error) throw productsResult.error;
        const formData = {
          brands: brandsResult.data ?? [],
          categories: categoriesResult.data ?? [],
          products: productsResult.data ?? [],
        };
        setBrands(formData.brands);
        setCategories(formData.categories);
        setProductList(formData.products);
        if (userId) await saveOfflineSnapshot(userId, "productFormData", formData);
      } catch (error) {
        if (!navigator.onLine) {
          try {
            const { data: { session } } = await supabase.auth.getSession();
            if (session?.user.id) {
              const cached = await loadOfflineSnapshot<{
                brands: { id: number; name: string }[];
                categories: { id: number; name: string }[];
                products: { id: string; name: string }[];
              }>(session.user.id, "productFormData");
              if (cached) {
                setBrands(cached.brands);
                setCategories(cached.categories);
                setProductList(cached.products);
                return;
              }
            }
          } catch (cacheError) {
            console.error("[EditProductPage] No se pudieron recuperar los datos auxiliares offline:", cacheError);
          }
        }
        console.error("[EditProductPage] Error cargando datos auxiliares:", error);
        toast.error(error instanceof Error ? error.message : "No se pudieron cargar los datos auxiliares.");
      }
    };
    void fetchData();
  }, []);

  useEffect(() => {
    const fetchProduct = async () => {
      if (!id) return;

      let data: Product | null = null;
      let activeBranches: Array<{ id: number; name: string }> = [];
      let stockRows: Array<{
        branch_id: number;
        stock: number | null;
        loose_stock_grams: number | null;
      }> = [];
      try {
        if (!navigator.onLine) {
          const { data: { session }, error: sessionError } = await supabase.auth.getSession();
          if (sessionError) throw sessionError;
          const userId = session?.user.id;
          if (!userId) throw new Error("No hay sesión para cargar el producto offline.");
          const [cachedProducts, cachedBranches, cachedStocks] = await Promise.all([
            loadOfflineSnapshot<Product[]>(userId, "products"),
            loadOfflineSnapshot<Array<{ id: number; name: string }>>(userId, "branches"),
            loadOfflineSnapshot<Array<{
              branch_id: number;
              product_id: string;
              stock: number | null;
              loose_stock_grams?: number | null;
            }>>(userId, "branchStocks"),
          ]);
          data = cachedProducts?.find((item) => item.id === id) ?? null;
          activeBranches = cachedBranches ?? [];
          stockRows = (cachedStocks ?? [])
            .filter((row) => row.product_id === id)
            .map(({ branch_id, stock, loose_stock_grams }) => ({
              branch_id,
              stock,
              loose_stock_grams: loose_stock_grams ?? 0,
            }));
          if (!data || !cachedBranches || !cachedStocks) {
            throw new Error("No hay una copia offline de este producto. Conectate y prepará los datos offline.");
          }
        } else {
          const [productRes, branchesRes, branchStockRes] = await Promise.all([
            supabase.from("products").select("*").eq("id", id).single(),
            (supabase as any).from("branches").select("id, name, is_active").eq("is_active", true).order("id", { ascending: true }),
            (supabase as any).from("branch_stock").select("branch_id, stock, loose_stock_grams").eq("product_id", id),
          ]);
          if (productRes.error) throw productRes.error;
          if (branchesRes.error) throw branchesRes.error;
          if (branchStockRes.error) throw branchStockRes.error;
          data = productRes.data;
          activeBranches = (branchesRes.data ?? []) as Array<{ id: number; name: string }>;
          stockRows = (branchStockRes.data ?? []) as Array<{
            branch_id: number;
            stock: number | null;
            loose_stock_grams: number | null;
          }>;
          const { data: { session } } = await supabase.auth.getSession();
          if (session?.user.id) {
            const cachedStocks = await loadOfflineSnapshot<
              Array<{
                branch_id: number;
                product_id: string;
                stock: number | null;
                loose_stock_grams?: number | null;
              }>
            >(session.user.id, "branchStocks");
            const updatedStocks = [
              ...(cachedStocks ?? []).filter((row) => row.product_id !== id),
              ...(branchStockRes.data ?? []).map((row: {
                branch_id: number;
                product_id: string;
                stock: number | null;
                loose_stock_grams: number | null;
              }) => row),
            ];
            await Promise.all([
              saveOfflineSnapshot(session.user.id, "branches", activeBranches),
              saveOfflineSnapshot(session.user.id, "branchStocks", updatedStocks),
            ]);
          }
        }
      } catch (error) {
        console.error("Error fetching product:", error);
        toast.error(error instanceof Error ? error.message : "No se pudo cargar el producto.");
        router.push("/dashboard/products");
        return;
      }

      if (data) {
        setProduct(data);
        setSku(data.sku);
        setName(data.name);
        setCostPrice(data.cost_price?.toString() || "");
        setPriceMinorista(data.price_minorista?.toString() || "");
        setPriceMayorista(data.price_mayorista?.toString() || "");
        setSellsByWeight(Boolean(data.sells_by_weight));
        setBagWeightKg(data.bag_weight_grams ? (data.bag_weight_grams / 1000).toString() : "");
        setBulkPriceMinorista(data.bulk_price_minorista?.toString() || "");
        setBulkPriceMayorista(data.bulk_price_mayorista?.toString() || "");
        setStock(data.stock?.toString() || "0");
        setSelectedBrand(data.brand_id?.toString() || "");
        setSelectedCategory(data.category_id?.toString() || "");

        setBranches(activeBranches);

        const stocksMap: Record<number, number> = {};
        const looseStocksMap: Record<number, number> = {};
        activeBranches.forEach((b) => {
          const found = stockRows.find((row) => Number(row.branch_id) === Number(b.id));
          stocksMap[b.id] = found ? Number(found.stock ?? 0) : 0;
          looseStocksMap[b.id] = found ? Number(found.loose_stock_grams ?? 0) / 1000 : 0;
        });
        setBranchStocks(stocksMap);
        setInitialBranchStocks(stocksMap);
        setBranchLooseStocks(looseStocksMap);
        setInitialBranchLooseStocks(looseStocksMap);

        if (data.promotion) {
          const p = data.promotion as any;
          setPromoEnabled(Boolean(p.enabled));
          setPromoBuyQty(p.buyQuantity ? p.buyQuantity.toString() : "10");
          setPromoGiftQty(p.giftQuantity ? p.giftQuantity.toString() : "1");
          setPromoGiftProductId(p.giftProductId || "same");
        }
      } else {
        console.error("No se encontró el producto en la sucursal o en la copia offline.");
        router.push("/dashboard/products");
      }
    };

    fetchProduct();
  }, [id, router]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    if (!sku || !name || !priceMinorista || !priceMayorista) {
      toast.error("Por favor, completa todos los campos requeridos.");
      return;
    }

    if (promoEnabled) {
      const buyQty = parseInt(promoBuyQty, 10);
      const giftQty = parseInt(promoGiftQty, 10);
      if (isNaN(buyQty) || buyQty <= 0 || isNaN(giftQty) || giftQty <= 0) {
        toast.error("Los valores 'Cada X unidades' y 'Regalar Y unidades' deben ser enteros mayores a 0.");
        return;
      }
    }
    if (sellsByWeight) {
      const bagWeight = Number(bagWeightKg);
      if (!Number.isFinite(bagWeight) || bagWeight <= 0) {
        toast.error("Indica un peso de bolsa mayor a cero.");
        return;
      }
      if (!bulkPriceMinorista || Number(bulkPriceMinorista) < 0 ||
          !bulkPriceMayorista || Number(bulkPriceMayorista) < 0) {
        toast.error("Indica los precios minorista y mayorista por kg.");
        return;
      }
    }

    const promotionPayload = promoEnabled
      ? {
          enabled: true,
          buyQuantity: parseInt(promoBuyQty, 10),
          giftQuantity: parseInt(promoGiftQty, 10),
          giftProductId: promoGiftProductId === "same" ? null : promoGiftProductId,
        }
      : {
          enabled: false,
          buyQuantity: 0,
          giftQuantity: 0,
          giftProductId: null,
        };

    const loadingToast = toast.loading("Actualizando producto...");

    try {
      const totalStock = branches.length > 0
        ? branches.reduce((sum, b) => sum + (Number(branchStocks[b.id]) || 0), 0)
        : parseInt(stock, 10) || 0;

      if (!product) throw new Error("No se pudo determinar el producto que se va a actualizar.");
      const updateData = {
        sku,
        name,
        cost_price: costPrice ? parseFloat(costPrice) : null,
        price_minorista: parseFloat(priceMinorista),
        price_mayorista: parseFloat(priceMayorista),
        sells_by_weight: sellsByWeight,
        bag_weight_grams: sellsByWeight ? Math.round(Number(bagWeightKg) * 1000) : null,
        bulk_price_minorista: sellsByWeight ? parseFloat(bulkPriceMinorista) : null,
        bulk_price_mayorista: sellsByWeight ? parseFloat(bulkPriceMayorista) : null,
        stock: totalStock,
        brand_id: selectedBrand ? parseInt(selectedBrand) : null,
        category_id: selectedCategory ? parseInt(selectedCategory) : null,
        promotion: promotionPayload,
      };
      const { data: { session }, error: sessionError } = await supabase.auth.getSession();
      if (sessionError) throw sessionError;
      if (!session?.user.id) throw new Error("No se pudo validar la sesión para actualizar el producto.");
      const branchList = branches.length > 0 ? branches : activeBranch ? [activeBranch] : [];
      const requestId = crypto.randomUUID();
      const productChanges = {
        ...updateData,
        barcode: product.barcode ?? null,
      };
      const operationPayload = {
        profile_id: session.user.id,
        product_id: id,
        product: productChanges,
        expected: {
          sku: product.sku,
          barcode: product.barcode ?? null,
          name: product.name,
          price_minorista: product.price_minorista,
          price_mayorista: product.price_mayorista,
          cost_price: product.cost_price,
          brand_id: product.brand_id,
          category_id: product.category_id,
          promotion: product.promotion ?? null,
          sells_by_weight: Boolean(product.sells_by_weight),
          bag_weight_grams: product.bag_weight_grams ?? null,
          bulk_price_minorista: product.bulk_price_minorista ?? null,
          bulk_price_mayorista: product.bulk_price_mayorista ?? null,
        },
        total_stock: totalStock,
        branch_stocks: branchList.map((branch) => ({
          branch_id: branch.id,
          branch_name: branch.name,
          expected_stock: Number(initialBranchStocks[branch.id]) || 0,
          stock: Number(branchStocks[branch.id]) || 0,
          expected_loose_stock_grams: Math.round((Number(initialBranchLooseStocks[branch.id]) || 0) * 1000),
          loose_stock_grams: Math.round((Number(branchLooseStocks[branch.id]) || 0) * 1000),
        })),
      };
      const submission = await submitOfflineOperation({
        id: requestId,
        userId: session.user.id,
        branchId: activeBranch?.id ?? null,
        type: "product_update",
        payload: operationPayload,
      });

      if (submission.queued) {
        try {
          const updatedProduct = { ...product, ...productChanges, stock: totalStock };
          const [cachedProducts, cachedStocks] = await Promise.all([
            loadOfflineSnapshot<Record<string, unknown>[]>(session.user.id, "products"),
            loadOfflineSnapshot<Array<{
              branch_id: number;
              product_id: string;
              stock: number | null;
              loose_stock_grams?: number | null;
            }>>(session.user.id, "branchStocks"),
          ]);
          if (cachedProducts) {
            await saveOfflineSnapshot(session.user.id, "products", cachedProducts.map((item) => item.id === id ? updatedProduct : item));
          }
          if (cachedStocks) {
            const nextStocks = cachedStocks.filter((row) => row.product_id !== id);
            for (const branch of branchList) {
              nextStocks.push({
                branch_id: branch.id,
                product_id: id,
                stock: Number(branchStocks[branch.id]) || 0,
                loose_stock_grams: Math.round((Number(branchLooseStocks[branch.id]) || 0) * 1000),
              });
            }
            await saveOfflineSnapshot(session.user.id, "branchStocks", nextStocks);
          }
          const cachedFormData = await loadOfflineSnapshot<{
            brands: { id: number; name: string }[];
            categories: { id: number; name: string }[];
            products: { id: string; name: string }[];
          }>(session.user.id, "productFormData");
          if (cachedFormData) {
            await saveOfflineSnapshot(session.user.id, "productFormData", {
              ...cachedFormData,
              products: cachedFormData.products.map((item) =>
                item.id === id ? { id, name } : item
              ),
            });
          }
          for (const branch of branchList) {
            const cachedBranchProducts = await loadOfflineSnapshot<BranchProduct[]>(
              session.user.id,
              `branchProducts:${branch.id}`
            );
            if (cachedBranchProducts) {
              await saveOfflineSnapshot(
                session.user.id,
                `branchProducts:${branch.id}`,
                cachedBranchProducts.map((item) =>
                  item.id === id
                    ? {
                        ...updatedProduct,
                        stock: Number(branchStocks[branch.id]) || 0,
                        loose_stock_grams: Math.round((Number(branchLooseStocks[branch.id]) || 0) * 1000),
                      }
                    : item
                )
              );
            }
          }
        } catch (cacheError) {
          console.error("[EditProductPage] No se pudo actualizar la copia local del producto:", cacheError);
          toast.error("La edición quedó pendiente, pero no se pudo actualizar el catálogo offline.");
        }
        toast.success("Edición guardada en este dispositivo. Queda pendiente de sincronización.", {
          id: loadingToast,
        });
      } else {
        toast.success("✅ Producto actualizado exitosamente", { id: loadingToast });
      }
      if (submission.queued) {
        window.location.assign("/dashboard/products");
      } else {
        router.push("/dashboard/products");
        router.refresh();
      }
    } catch (error: any) {
      console.error("Error updating product:", error);
      toast.error(`Error al actualizar: ${error.message}`, {
        id: loadingToast,
      });
    }
  };

  if (!product) {
    return (
      <div className="p-6 bg-slate-50 dark:bg-slate-950 min-h-full flex items-center justify-center">
        <div className="flex flex-col items-center gap-2">
          <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-indigo-600"></div>
          <span className="text-3xs font-bold text-slate-400 uppercase tracking-wider">Cargando producto...</span>
        </div>
      </div>
    );
  }

  return (
    <div className="p-6 bg-slate-50 dark:bg-slate-950 min-h-full text-slate-800 dark:text-slate-100">
      <div className="max-w-[850px] mx-auto space-y-6">
        
        {/* BOTÓN VOLVER */}
        <div>
          <Link
            href="/dashboard/products"
            className="inline-flex items-center gap-1.5 text-xs font-semibold text-indigo-600 hover:text-indigo-755 dark:text-indigo-400 transition-colors"
          >
            <FaArrowLeft /> Volver al Catálogo
          </Link>
        </div>

        {/* CABECERA */}
        <div className="group relative overflow-hidden rounded-2xl border border-indigo-150 dark:border-indigo-900/40 bg-white dark:bg-slate-900 p-5 shadow-2xs flex items-center gap-4 text-left">
          <div className="absolute -right-6 -top-6 h-16 w-16 rounded-full bg-indigo-50/50 dark:bg-indigo-950/20" />
          <span className="relative flex h-11 w-11 items-center justify-center rounded-xl bg-gradient-to-br from-indigo-500 to-indigo-600 text-white shadow-3xs flex-shrink-0 text-base">
            <FaEdit />
          </span>
          <div className="relative">
            <h1 className="text-lg font-black text-slate-900 dark:text-slate-50 leading-none">
              Editar Producto
            </h1>
            <p className="text-xs text-slate-500 mt-2">
              Editando la información de: <span className="font-bold text-slate-850 dark:text-slate-100">{product.name}</span>
            </p>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="space-y-6">
          
          {/* SECCIÓN 1: IDENTIFICACIÓN Y DETALLES */}
          <div className="bg-white dark:bg-slate-900 rounded-2xl shadow-sm border border-slate-100 dark:border-slate-800 p-6 space-y-6">
            <div className="flex items-center gap-3 border-b border-slate-100 dark:border-slate-800 pb-3">
              <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-indigo-500 to-indigo-600 text-white shadow-3xs flex-shrink-0 text-sm">
                <FaTag />
              </span>
              <div>
                <h2 className="text-xs font-black uppercase tracking-wider text-slate-700 dark:text-slate-350">
                  Información del Producto
                </h2>
                <p className="text-[10px] text-slate-450 dark:text-slate-500 font-medium">
                  Identificación general, SKU y código de barras
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {/* Nombre */}
              <div className="md:col-span-2">
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-350 mb-1.5">
                  Nombre del Producto *
                </label>
                <input
                  type="text"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  required
                  placeholder="Ej: Alimento Balanceado Perros Adultos 15kg"
                  className="w-full px-3.5 py-2 border border-slate-200 dark:border-slate-700 rounded-xl text-xs font-semibold bg-slate-50/50 dark:bg-slate-950 placeholder:text-slate-400"
                />
              </div>

              {/* SKU */}
              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-350 mb-1.5">
                  SKU (Código) *
                </label>
                <input
                  type="text"
                  value={sku}
                  onChange={(e) => setSku(e.target.value)}
                  required
                  placeholder="Ej: ALIM-PERR-001"
                  className="w-full px-3.5 py-2 border border-slate-200 dark:border-slate-700 rounded-xl text-xs font-mono font-semibold bg-slate-50/50 dark:bg-slate-950 placeholder:text-slate-400"
                />
              </div>

              {/* Código de barras read-only or customizable */}
              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-350 mb-1.5">
                  Código de Barras
                </label>
                <input
                  type="text"
                  value={(product as any)?.barcode || "Sin registrar"}
                  disabled
                  className="w-full px-3.5 py-2 border border-slate-200 dark:border-slate-800 rounded-xl text-xs font-mono font-semibold bg-slate-100 dark:bg-slate-950/40 text-slate-450 dark:text-slate-500 cursor-not-allowed"
                />
              </div>
            </div>
          </div>

          {/* SECCIÓN 2: CLASIFICACIÓN */}
          <div className="bg-white dark:bg-slate-900 rounded-2xl shadow-sm border border-slate-100 dark:border-slate-800 p-6 space-y-6">
            <div className="flex items-center gap-3 border-b border-slate-100 dark:border-slate-800 pb-3">
              <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-amber-500 to-amber-600 text-white shadow-3xs flex-shrink-0 text-sm">
                <FaLayerGroup />
              </span>
              <div>
                <h2 className="text-xs font-black uppercase tracking-wider text-slate-700 dark:text-slate-350">
                  Clasificación y Filtros
                </h2>
                <p className="text-[10px] text-slate-450 dark:text-slate-500 font-medium">
                  Asigna marcas y categorías para organizar el catálogo
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {/* Marca */}
              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-350 mb-1.5">
                  Marca
                </label>
                <select
                  value={selectedBrand}
                  onChange={(e) => setSelectedBrand(e.target.value)}
                  className="w-full px-3.5 py-2 border border-slate-200 dark:border-slate-700 rounded-xl text-xs font-semibold bg-slate-50/50 dark:bg-slate-950"
                >
                  <option value="">Seleccionar Marca...</option>
                  {brands.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                    </option>
                  ))}
                </select>
              </div>

              {/* Categoría */}
              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-355 mb-1.5">
                  Categoría
                </label>
                <select
                  value={selectedCategory}
                  onChange={(e) => setSelectedCategory(e.target.value)}
                  className="w-full px-3.5 py-2 border border-slate-200 dark:border-slate-700 rounded-xl text-xs font-semibold bg-slate-50/50 dark:bg-slate-950"
                >
                  <option value="">Seleccionar Categoría...</option>
                  {categories.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </div>

          {/* SECCIÓN 3: PRECIOS Y STOCK */}
          <div className="bg-white dark:bg-slate-900 rounded-2xl shadow-sm border border-slate-100 dark:border-slate-800 p-6 space-y-6">
            <div className="flex items-center gap-3 border-b border-slate-100 dark:border-slate-800 pb-3">
              <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-emerald-500 to-emerald-600 text-white shadow-3xs flex-shrink-0 text-sm">
                <FaDollarSign />
              </span>
              <div>
                <h2 className="text-xs font-black uppercase tracking-wider text-slate-700 dark:text-slate-350">
                  Lista de Precios y Stock
                </h2>
                <p className="text-[10px] text-slate-450 dark:text-slate-500 font-medium">
                  Costos de adquisición, precios de venta y control de stock
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              {/* Costo */}
              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-350 mb-1.5">
                  Costo de Adquisición
                </label>
                <div className="relative">
                  <span className="absolute left-3.5 top-1/2 transform -translate-y-1/2 text-slate-450 dark:text-slate-500 font-bold text-xs">$</span>
                  <input
                    type="number"
                    value={costPrice}
                    onChange={(e) => setCostPrice(e.target.value)}
                    step="0.01"
                    placeholder="0.00"
                    className="w-full pl-7 pr-3 py-2 border border-slate-200 dark:border-slate-700 rounded-xl text-xs font-semibold bg-slate-50/50 dark:bg-slate-950 placeholder:text-slate-400"
                  />
                </div>
              </div>

              {/* Precio Minorista */}
              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-355 mb-1.5">
                  Precio Minorista *
                </label>
                <div className="relative">
                  <span className="absolute left-3.5 top-1/2 transform -translate-y-1/2 text-slate-450 dark:text-slate-500 font-bold text-xs">$</span>
                  <input
                    type="number"
                    value={priceMinorista}
                    onChange={(e) => setPriceMinorista(e.target.value)}
                    required
                    step="0.01"
                    placeholder="0.00"
                    className="w-full pl-7 pr-3 py-2 border border-slate-200 dark:border-slate-700 rounded-xl text-xs font-semibold bg-slate-50/50 dark:bg-slate-950 placeholder:text-slate-400"
                  />
                </div>
              </div>

              {/* Precio Mayorista */}
              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-355 mb-1.5">
                  Precio Mayorista *
                </label>
                <div className="relative">
                  <span className="absolute left-3.5 top-1/2 transform -translate-y-1/2 text-slate-450 dark:text-slate-500 font-bold text-xs">$</span>
                  <input
                    type="number"
                    value={priceMayorista}
                    onChange={(e) => setPriceMayorista(e.target.value)}
                    required
                    step="0.01"
                    placeholder="0.00"
                    className="w-full pl-7 pr-3 py-2 border border-slate-200 dark:border-slate-700 rounded-xl text-xs font-semibold bg-slate-50/50 dark:bg-slate-950 placeholder:text-slate-400"
                  />
                </div>
              </div>
            </div>

            <div className="rounded-xl border border-amber-200 bg-amber-50/60 p-4 dark:border-amber-900/50 dark:bg-amber-950/20">
              <label className="flex items-center gap-2 text-xs font-bold text-slate-800 dark:text-slate-100">
                <input
                  type="checkbox"
                  checked={sellsByWeight}
                  onChange={(e) => setSellsByWeight(e.target.checked)}
                  className="h-4 w-4 rounded border-slate-300 text-amber-600 focus:ring-amber-500"
                />
                Permitir venta suelta por peso
              </label>
              <p className="mt-1 text-[10px] text-slate-500 dark:text-slate-400">
                El stock cerrado se controla en bolsas; el suelto se guarda en gramos por sucursal.
              </p>
              {sellsByWeight && (
                <div className="mt-4 grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label className="mb-1 block text-xs font-semibold">Peso por bolsa (kg) *</label>
                    <input
                      type="number"
                      min="0.001"
                      step="0.001"
                      required
                      value={bagWeightKg}
                      onChange={(e) => setBagWeightKg(e.target.value)}
                      placeholder="Ej: 15"
                      className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-semibold">Precio suelto minorista / kg *</label>
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      required
                      value={bulkPriceMinorista}
                      onChange={(e) => setBulkPriceMinorista(e.target.value)}
                      placeholder="0.00"
                      className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-semibold">Precio suelto mayorista / kg *</label>
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      required
                      value={bulkPriceMayorista}
                      onChange={(e) => setBulkPriceMayorista(e.target.value)}
                      placeholder="0.00"
                      className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900"
                    />
                  </div>
                </div>
              )}
            </div>

            {/* SECCIÓN STOCK POR SUCURSAL */}
            <div className="pt-4 border-t border-slate-100 dark:border-slate-800 space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1">
                <div>
                  <h3 className="text-xs font-bold text-slate-800 dark:text-slate-200 flex items-center gap-1.5">
                    <FaWarehouse className="text-emerald-500 text-xs" />
                    Stock por Sucursal
                  </h3>
                  <p className="text-[10px] text-slate-450 dark:text-slate-500">
                    Modificá las cantidades de forma independiente para cada sucursal
                  </p>
                </div>
                <span className="text-xs font-extrabold text-emerald-600 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-950/40 px-2.5 py-1 rounded-lg border border-emerald-200 dark:border-emerald-800/40 w-fit">
                  Total cerrado: {branches.reduce((acc, b) => acc + (Number(branchStocks[b.id]) || 0), 0)} bolsas
                  {sellsByWeight && ` · Suelto: ${branches.reduce((acc, b) => acc + (Number(branchLooseStocks[b.id]) || 0), 0).toLocaleString("es-AR", { maximumFractionDigits: 3 })} kg`}
                </span>
              </div>

              {branches.length === 0 ? (
                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-355 mb-1.5">
                    Stock Actual *
                  </label>
                  <input
                    type="number"
                    value={stock}
                    onChange={(e) => setStock(e.target.value)}
                    required
                    placeholder="0"
                    className="w-full px-3.5 py-2 border border-slate-200 dark:border-slate-700 rounded-xl text-xs font-semibold bg-slate-50/50 dark:bg-slate-950 placeholder:text-slate-400"
                  />
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                  {branches.map((b) => {
                    const isCurrent = activeBranch?.id === b.id;
                    return (
                      <div
                        key={b.id}
                        className={`p-3.5 rounded-xl border transition-all ${
                          isCurrent
                            ? "border-emerald-500/60 bg-emerald-500/5 dark:bg-emerald-950/20 shadow-2xs"
                            : "border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-950"
                        }`}
                      >
                        <div className="flex items-center justify-between mb-2">
                          <span className="text-xs font-bold text-slate-800 dark:text-slate-200 truncate flex items-center gap-1.5">
                            <span className={`w-2 h-2 rounded-full ${isCurrent ? "bg-emerald-500" : "bg-slate-400"}`} />
                            {b.name}
                          </span>
                          {isCurrent && (
                            <span className="text-[10px] font-extrabold text-emerald-700 dark:text-emerald-300 bg-emerald-100 dark:bg-emerald-900/60 px-1.5 py-0.5 rounded-md">
                              Activa
                            </span>
                          )}
                        </div>
                        <div className="relative">
                          <input
                            type="number"
                            min="0"
                            value={branchStocks[b.id] ?? 0}
                            onChange={(e) => {
                              const val = parseInt(e.target.value, 10);
                              setBranchStocks((prev) => ({
                                ...prev,
                                [b.id]: isNaN(val) ? 0 : Math.max(0, val),
                              }));
                            }}
                            className="w-full pl-3 pr-16 py-2 border border-slate-200 dark:border-slate-700 rounded-lg text-xs font-bold bg-white dark:bg-slate-900 text-slate-900 dark:text-white outline-none focus:ring-2 focus:ring-emerald-500"
                            placeholder="0"
                          />
                          <span className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[10px] text-slate-400 font-semibold pointer-events-none">
                            unidades
                          </span>
                        </div>
                        {sellsByWeight && (
                          <label className="mt-3 block text-[10px] font-semibold text-slate-600 dark:text-slate-400">
                            Stock suelto (kg)
                            <input
                              type="number"
                              min="0"
                              step="0.001"
                              value={branchLooseStocks[b.id] ?? 0}
                              onChange={(e) => {
                                const value = Number(e.target.value);
                                setBranchLooseStocks((prev) => ({
                                  ...prev,
                                  [b.id]: Number.isFinite(value) ? Math.max(0, value) : 0,
                                }));
                              }}
                              className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-bold text-slate-900 outline-none focus:ring-2 focus:ring-amber-500 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                            />
                          </label>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>

          {/* SECCIÓN 3: PROMOCIÓN POR CANTIDAD */}
          <div className="bg-white dark:bg-slate-900 rounded-2xl shadow-sm border border-slate-100 dark:border-slate-800 p-6 space-y-6">
            <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-3">
              <div className="flex items-center gap-3">
                <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-amber-500 to-amber-600 text-white shadow-3xs flex-shrink-0 text-sm">
                  <FaGift />
                </span>
                <div>
                  <h2 className="text-xs font-black uppercase tracking-wider text-slate-700 dark:text-slate-350">
                    Promoción por cantidad
                  </h2>
                  <p className="text-[10px] text-slate-450 dark:text-slate-500 font-medium">
                    Configurar regla de regalo ("Cada X unidades vendidas, regalar Y unidades")
                  </p>
                </div>
              </div>
              <label className="relative inline-flex items-center cursor-pointer">
                <input
                  type="checkbox"
                  checked={promoEnabled}
                  onChange={(e) => setPromoEnabled(e.target.checked)}
                  className="sr-only peer"
                />
                <div className="w-11 h-6 bg-slate-200 peer-focus:outline-none rounded-full peer dark:bg-slate-700 peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-slate-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all dark:border-slate-600 peer-checked:bg-amber-500"></div>
                <span className="ml-2 text-xs font-bold text-slate-700 dark:text-slate-300">
                  Activar promoción
                </span>
              </label>
            </div>

            {promoEnabled && (
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-1 animate-in fade-in duration-200">
                {/* Cada X unidades */}
                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-350 mb-1.5">
                    Cada X unidades *
                  </label>
                  <input
                    type="number"
                    min="1"
                    value={promoBuyQty}
                    onChange={(e) => setPromoBuyQty(e.target.value)}
                    required={promoEnabled}
                    placeholder="Ej: 10"
                    className="w-full px-3.5 py-2 border border-slate-200 dark:border-slate-700 rounded-xl text-xs font-semibold bg-slate-50/50 dark:bg-slate-950 placeholder:text-slate-400"
                  />
                  <p className="text-[10px] text-slate-400 mt-1">Cantidad vendida requerida</p>
                </div>

                {/* Regalar Y unidades */}
                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-350 mb-1.5">
                    Regalar Y unidades *
                  </label>
                  <input
                    type="number"
                    min="1"
                    value={promoGiftQty}
                    onChange={(e) => setPromoGiftQty(e.target.value)}
                    required={promoEnabled}
                    placeholder="Ej: 1"
                    className="w-full px-3.5 py-2 border border-slate-200 dark:border-slate-700 rounded-xl text-xs font-semibold bg-slate-50/50 dark:bg-slate-950 placeholder:text-slate-400"
                  />
                  <p className="text-[10px] text-slate-400 mt-1">Cantidad entregada de regalo</p>
                </div>

                {/* Selector de producto de regalo */}
                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-350 mb-1.5">
                    Producto de regalo
                  </label>
                  <select
                    value={promoGiftProductId}
                    onChange={(e) => setPromoGiftProductId(e.target.value)}
                    className="w-full px-3.5 py-2 border border-slate-200 dark:border-slate-700 rounded-xl text-xs font-semibold bg-slate-50/50 dark:bg-slate-950 text-slate-800 dark:text-slate-100"
                  >
                    <option value="same">El mismo producto</option>
                    {productList
                      .filter((p) => p.id !== id)
                      .map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                  </select>
                  <p className="text-[10px] text-slate-400 mt-1">Por defecto: El mismo producto</p>
                </div>
              </div>
            )}
          </div>

          {/* BOTONES DE ACCIÓN */}
          <div className="flex justify-end gap-3 pt-2">
            <button
              type="button"
              onClick={() => router.back()}
              className="px-4 py-2 border rounded-xl text-xs font-bold text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-850 transition-colors"
            >
              Cancelar
            </button>
            <button
              type="submit"
              className="inline-flex items-center gap-1.5 px-5 py-2 bg-indigo-600 hover:bg-indigo-755 text-white text-xs font-extrabold rounded-xl shadow-sm transition-colors"
            >
              <FaSave className="w-3.5 h-3.5" /> Actualizar Producto
            </button>
          </div>
        </form>

      </div>
    </div>
  );
}
