"use client";

import { useState, useEffect } from "react";
import { Product } from "../types";
import toast from "react-hot-toast";
import { FaSearch, FaBarcode } from "react-icons/fa";
import { useBranch } from "@/contexts/BranchContext";
import { getCustomerProductPrice, isWholesaleCustomer } from "../pricing";
import { loadBranchProducts } from "@/lib/offlineCatalog";

interface ProductSearchProps {
  onProductSelect: (
    product: Product,
    presentation?: "bag" | "bulk",
    bulkWeightGrams?: number
  ) => void;
  isEditingTab: boolean;
  customerType?: string | null;
}

export default function ProductSearch({
  onProductSelect,
  isEditingTab,
  customerType,
}: ProductSearchProps) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<Product[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [barcodeBuffer, setBarcodeBuffer] = useState("");
  const [lastKeyTime, setLastKeyTime] = useState(0);
  const [presentationFilter, setPresentationFilter] = useState<"all" | "bag" | "bulk">("all");
  const [bulkProduct, setBulkProduct] = useState<Product | null>(null);
  const [bulkWeightKg, setBulkWeightKg] = useState("");
  const { activeBranch } = useBranch();
  const isWholesale = isWholesaleCustomer(customerType);

  const hasBagStock = (product: Product) => Number(product.stock ?? 0) > 0;
  const hasBulkAvailability = (product: Product) =>
    Boolean(product.sells_by_weight) &&
    (Number((product as Product & { loose_stock_grams?: number }).loose_stock_grams ?? 0) > 0 ||
      hasBagStock(product));

  // Detectar entrada de lector de código de barras
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // No procesar si se está editando una pestaña
      if (isEditingTab) {
        return;
      }

      const currentTime = Date.now();
      const timeDiff = currentTime - lastKeyTime;

      // Si es Enter y hay un buffer, procesar como código de barras
      if (e.key === "Enter" && barcodeBuffer.length > 0) {
        e.preventDefault();
        e.stopPropagation();
        searchByBarcode(barcodeBuffer);
        setBarcodeBuffer("");
        setLastKeyTime(0);
        setQuery(""); // Limpiar el campo de búsqueda
        return;
      }

      // Acumular caracteres si vienen rápido (< 50ms entre teclas = lector)
      if (
        timeDiff < 50 &&
        e.key.length === 1 &&
        !e.ctrlKey &&
        !e.altKey &&
        !e.metaKey
      ) {
        e.preventDefault(); // Prevenir que escriba en el input
        e.stopPropagation();
        setBarcodeBuffer((prev) => prev + e.key);
        setLastKeyTime(currentTime);
      } else if (timeDiff >= 50 && e.key.length === 1) {
        // Reset si hay pausa (escritura manual) - dejar escribir normalmente
        setBarcodeBuffer(e.key);
        setLastKeyTime(currentTime);
      }
    };

    window.addEventListener("keydown", handleKeyDown, true); // true = capture phase
    return () => window.removeEventListener("keydown", handleKeyDown, true);
  }, [barcodeBuffer, lastKeyTime, isEditingTab]);

  const searchByBarcode = async (barcode: string) => {
    setIsLoading(true);
    try {
      const branchProducts = activeBranch ? await loadBranchProducts(activeBranch.id) : [];
      const exactMatch = branchProducts.find(
        (product) => product.sku.toLowerCase() === barcode.trim().toLowerCase()
      );

      if (exactMatch) {
        if (hasBagStock(exactMatch) && presentationFilter !== "bulk") {
          onProductSelect(exactMatch, "bag");
          toast.success(`✓ ${exactMatch.name} agregado`);
          return;
        }
        if (hasBulkAvailability(exactMatch) &&
          presentationFilter !== "bag" &&
          (presentationFilter === "bulk" || !hasBagStock(exactMatch))) {
          setBulkProduct(exactMatch);
          setBulkWeightKg("");
          toast("Indica el peso para agregarlo suelto.");
          return;
        }
        toast.error(
          presentationFilter === "bag"
            ? "Ese producto no tiene bolsas cerradas en la sucursal activa."
            : "Ese producto no tiene stock disponible en la sucursal activa."
        );
        return;
      }

      const normalizedBarcode = barcode.trim().toLowerCase();
      const availableProducts = branchProducts
        .filter((product) =>
          (hasBagStock(product) || hasBulkAvailability(product)) &&
          (product.name.toLowerCase().includes(normalizedBarcode) ||
            product.sku.toLowerCase().includes(normalizedBarcode))
        )
        .slice(0, 5);
      if (availableProducts.length > 0) {
        // Si hay solo un resultado, agregarlo automáticamente
        if (availableProducts.length === 1) {
          onProductSelect(availableProducts[0]);
          toast.success(`✓ ${availableProducts[0].name} agregado`);
        } else {
          // Si hay múltiples resultados, mostrarlos para que el usuario seleccione
          setResults(availableProducts);
          setQuery(barcode);
          toast(`Se encontraron ${availableProducts.length} productos`, {
            icon: "🔍",
          });
        }
      } else {
        toast.error(`No se encontró ningún producto con "${barcode}"`);
      }
    } catch (error) {
      console.error("Error buscando producto:", error);
      toast.error("Error al buscar el producto");
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    if (query.length < 2) {
      setResults([]);
      return;
    }

    const fetchProducts = async () => {
      setIsLoading(true);
      try {
        if (!activeBranch) {
          setResults([]);
          return;
        }
        const products = await loadBranchProducts(activeBranch.id);
        const normalizedQuery = query.trim().toLowerCase();
        setResults(products
          .filter((product) =>
            (hasBagStock(product) || hasBulkAvailability(product)) &&
            (product.name.toLowerCase().includes(normalizedQuery) ||
              product.sku.toLowerCase().includes(normalizedQuery))
          )
          .slice(0, 5));
      } catch (error) {
        console.error("Error buscando productos:", error);
        toast.error("Error al buscar productos");
      } finally {
        setIsLoading(false);
      }
    };

    const debounce = setTimeout(fetchProducts, 300);
    return () => clearTimeout(debounce);
  }, [query, activeBranch]);

  const handleSelect = (product: Product) => {
    onProductSelect(product, "bag");
    setQuery("");
    setResults([]);
  };

  const visibleResults = results.filter((product) => {
    if (presentationFilter === "bag") return hasBagStock(product);
    if (presentationFilter === "bulk") return hasBulkAvailability(product);
    return hasBagStock(product) || hasBulkAvailability(product);
  });

  const confirmBulkProduct = () => {
    const grams = Math.round(Number(bulkWeightKg) * 1000);
    if (!bulkProduct || !Number.isFinite(grams) || grams <= 0) {
      toast.error("Ingresa un peso mayor a cero.");
      return;
    }
    onProductSelect(bulkProduct, "bulk", grams);
    setBulkProduct(null);
    setBulkWeightKg("");
    setQuery("");
    setResults([]);
  };

  // Detectar Enter en el input para búsqueda rápida por SKU
  const handleInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter" && query.trim().length > 0) {
      e.preventDefault();
      // Intentar buscar por SKU primero
      searchByBarcode(query.trim());
      setQuery("");
    }
  };

  return (
    <div className="relative w-full">
      <div className="relative">
        <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none">
          <FaSearch className="text-gray-400" />
        </div>
        <input
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={handleInputKeyDown}
          placeholder="Buscar producto o escanear..."
          className="w-full pl-10 pr-4 py-3 border border-gray-300 dark:border-slate-600 rounded-xl focus:ring-2 focus:ring-blue-500 focus:border-transparent shadow-sm transition-all text-base bg-white dark:bg-slate-900"
        />
        {isLoading && (
          <div className="absolute right-3 top-3">
            <div className="animate-spin h-5 w-5 border-2 border-blue-500 border-t-transparent rounded-full"></div>
          </div>
        )}
      </div>

      <div className="flex items-center gap-2 mt-2 text-xs text-gray-500 dark:text-slate-400 px-1">
        <FaBarcode />
        <span>Escanea un código o escribe y presiona Enter</span>
      </div>

      <div className="mt-3 flex flex-wrap gap-2">
        {([
          ["all", "Todos"],
          ["bag", "Bolsas armadas"],
          ["bulk", "Suelto"],
        ] as const).map(([value, label]) => (
          <button
            key={value}
            type="button"
            onClick={() => setPresentationFilter(value)}
            className={`rounded-full px-3 py-1 text-xs font-semibold transition-colors ${
              presentationFilter === value
                ? "bg-blue-600 text-white"
                : "bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300"
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {visibleResults.length > 0 && (
        <ul className="absolute z-50 w-full mt-2 bg-white dark:bg-slate-900 border border-gray-200 dark:border-slate-700 rounded-xl shadow-xl max-h-80 overflow-y-auto divide-y divide-gray-100 animate-fadeIn">
          {visibleResults.map((product) => (
            <li
              key={product.id}
              className="px-4 py-3 hover:bg-blue-50 dark:hover:bg-blue-950/20 transition-colors group"
            >
              <div className="flex justify-between items-center">
                <div>
                  <span className="font-semibold text-gray-800 dark:text-slate-100 block group-hover:text-blue-700 transition-colors">
                    {product.name}
                  </span>
                  {product.sku && (
                    <span className="text-xs text-gray-500 dark:text-slate-400 bg-gray-100 dark:bg-slate-800 px-2 py-0.5 rounded-full">
                      SKU: {product.sku}
                    </span>
                  )}
                </div>
                <div className="text-right">
                  <div
                    className={`text-sm font-medium ${
                      hasBagStock(product) || hasBulkAvailability(product)
                        ? "text-green-600"
                        : "text-red-600"
                    }`}
                  >
                    {hasBagStock(product) ? `${product.stock} bolsas` : "Sin bolsas cerradas"}
                  </div>
                  <div className="text-xs text-gray-400">
                    Bolsa: ${getCustomerProductPrice(product, customerType).toLocaleString("es-AR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                  </div>
                </div>
              </div>
              <div className="mt-3 flex flex-wrap gap-2">
                {hasBagStock(product) && (
                  <button
                    type="button"
                    onClick={() => handleSelect(product)}
                    className="rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-blue-700"
                  >
                    Agregar bolsa
                  </button>
                )}
                {hasBulkAvailability(product) && (
                  <button
                    type="button"
                    onClick={() => {
                      setBulkProduct(product);
                      setBulkWeightKg("");
                    }}
                    className="rounded-lg bg-amber-500 px-3 py-1.5 text-xs font-bold text-white hover:bg-amber-600"
                  >
                    Suelto · ${Number(isWholesale
                      ? product.bulk_price_mayorista
                      : product.bulk_price_minorista
                    ).toLocaleString("es-AR", { minimumFractionDigits: 2 })}/kg
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      {results.length > 0 && visibleResults.length === 0 && (
        <p className="mt-3 text-xs text-slate-500">No hay productos disponibles en esta presentación.</p>
      )}

      {bulkProduct && (
        <div className="fixed inset-0 z-[120] flex items-center justify-center bg-slate-950/60 p-4">
          <div className="w-full max-w-sm rounded-2xl bg-white p-5 shadow-xl dark:bg-slate-900">
            <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">Venta suelta</h3>
            <p className="mt-1 text-sm text-slate-500">{bulkProduct.name}</p>
            <label className="mt-4 block text-xs font-semibold text-slate-700 dark:text-slate-300">
              Peso a vender (kg)
              <input
                autoFocus
                type="number"
                min="0.001"
                step="0.001"
                value={bulkWeightKg}
                onChange={(event) => setBulkWeightKg(event.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                placeholder="Ej: 0.500"
              />
            </label>
            <p className="mt-2 text-xs text-slate-500">
              Suelto disponible: {(Number((bulkProduct as Product & { loose_stock_grams?: number }).loose_stock_grams ?? 0) / 1000).toLocaleString("es-AR", { maximumFractionDigits: 3 })} kg. Si no alcanza, se abrirán bolsas automáticamente.
            </p>
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setBulkProduct(null)}
                className="rounded-lg px-3 py-2 text-sm font-semibold text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={confirmBulkProduct}
                className="rounded-lg bg-amber-600 px-4 py-2 text-sm font-bold text-white hover:bg-amber-700"
              >
                Agregar suelto
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
