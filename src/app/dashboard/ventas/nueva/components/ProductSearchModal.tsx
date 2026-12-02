"use client";

import { useState, useEffect } from "react";
import { Product } from "../types";
import toast from "react-hot-toast";
import { FaTimes, FaSearch } from "react-icons/fa";
import { useBranch } from "@/contexts/BranchContext";
import { getCustomerProductPrice, isWholesaleCustomer } from "../pricing";
import { loadBranchProducts } from "@/lib/offlineCatalog";

interface ProductSearchModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSelectProduct: (
    product: Product,
    presentation?: "bag" | "bulk",
    bulkWeightGrams?: number
  ) => void;
  customerType?: string | null;
}

export default function ProductSearchModal({
  isOpen,
  onClose,
  onSelectProduct,
  customerType,
}: ProductSearchModalProps) {
  const [searchQuery, setSearchQuery] = useState("");
  const [products, setProducts] = useState<Product[]>([]);
  const [filteredProducts, setFilteredProducts] = useState<Product[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [selectedIndex, setSelectedIndex] = useState(0);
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
  const visibleProducts = filteredProducts.filter((product) => {
    if (presentationFilter === "bag") return hasBagStock(product);
    if (presentationFilter === "bulk") return hasBulkAvailability(product);
    return hasBagStock(product) || hasBulkAvailability(product);
  });

  useEffect(() => {
    setSelectedIndex(0);
  }, [presentationFilter]);

  // Scroll automático al elemento seleccionado cuando cambia el índice
  useEffect(() => {
    const selectedElement = document.querySelector(
      `[data-product-index="${selectedIndex}"]`
    );
    if (selectedElement) {
      selectedElement.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
  }, [selectedIndex]);

  // Cargar productos cuando se abre el modal
  useEffect(() => {
    if (isOpen) {
      loadProducts();
      setSearchQuery("");
      setSelectedIndex(0);
    }
  }, [isOpen, activeBranch]);

  const loadProducts = async () => {
    setIsLoading(true);
    try {
      const availableProducts = activeBranch
        ? (await loadBranchProducts(activeBranch.id)).filter(
            (product) => hasBagStock(product) || hasBulkAvailability(product)
          )
        : [];
      setProducts(availableProducts);
      setFilteredProducts(availableProducts);
    } catch (error) {
      console.error("Error cargando productos:", error);
      toast.error("Error al cargar productos");
    } finally {
      setIsLoading(false);
    }
  };

  // Filtrar productos según búsqueda
  useEffect(() => {
    if (searchQuery.trim() === "") {
      setFilteredProducts(products);
      setSelectedIndex(0);
      return;
    }

    const query = searchQuery.toLowerCase();
    const filtered = products.filter(
      (p) =>
        p.name.toLowerCase().includes(query) ||
        p.sku?.toLowerCase().includes(query) ||
        p.description?.toLowerCase().includes(query)
    );
    setFilteredProducts(filtered);
    setSelectedIndex(0);
  }, [searchQuery, products]);

  // Navegación con teclado
  useEffect(() => {
    if (!isOpen) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        setSelectedIndex((prev) =>
          prev < visibleProducts.length - 1 ? prev + 1 : prev
        );
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        setSelectedIndex((prev) => (prev > 0 ? prev - 1 : prev));
      } else if (e.key === "Enter" && visibleProducts[selectedIndex]) {
        e.preventDefault();
        handleSelectProduct(visibleProducts[selectedIndex]);
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isOpen, visibleProducts, selectedIndex, presentationFilter]);

  const handleSelectProduct = (
    product: Product,
    presentation?: "bag" | "bulk"
  ) => {
    const selectedPresentation = presentation ?? (
      presentationFilter === "bulk" || !hasBagStock(product) ? "bulk" : "bag"
    );
    if (selectedPresentation === "bag" && hasBagStock(product)) {
      onSelectProduct(product, "bag");
      onClose();
      toast.success(`✓ ${product.name} agregado`);
      return;
    }
    if (selectedPresentation === "bulk" && hasBulkAvailability(product)) {
      setBulkProduct(product);
      setBulkWeightKg("");
      return;
    }
    toast.error("No hay stock disponible en esta presentación.");
  };

  const confirmBulkSale = () => {
    const grams = Math.round(Number(bulkWeightKg) * 1000);
    if (!bulkProduct || !Number.isFinite(grams) || grams <= 0) {
      toast.error("Ingresa un peso mayor a cero.");
      return;
    }
    onSelectProduct(bulkProduct, "bulk", grams);
    onClose();
    setBulkProduct(null);
    setBulkWeightKg("");
    toast.success(`${(grams / 1000).toLocaleString("es-AR")} kg agregado`);
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center z-50 p-4 animate-fadeIn">
      <div className="bg-white dark:bg-slate-900 rounded-2xl shadow-2xl max-w-4xl w-full max-h-[90vh] flex flex-col transform transition-all scale-100">
        {/* Header */}
        <div className="bg-gradient-to-r from-purple-600 to-indigo-600 p-6 rounded-t-2xl">
          <div className="flex justify-between items-center">
            <div>
              <h2 className="text-2xl font-bold text-white mb-1 flex items-center gap-2">
                <FaSearch className="text-purple-200" /> Buscar Productos
              </h2>
              <p className="text-purple-100 text-sm">
                {visibleProducts.length} productos encontrados
              </p>
            </div>
            <button
              onClick={onClose}
              className="text-white/80 hover:text-white hover:bg-white dark:bg-slate-900/20 rounded-full p-2 transition-all"
            >
              <FaTimes size={24} />
            </button>
          </div>

          {/* Buscador */}
          <div className="mt-6">
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Buscar por nombre, SKU o descripción..."
              autoFocus
              className="w-full px-5 py-4 rounded-xl text-gray-900 dark:text-slate-50 placeholder-gray-400 focus:outline-none focus:ring-4 focus:ring-white/30 text-lg shadow-lg"
            />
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
                className={`rounded-full px-3 py-1 text-xs font-semibold ${
                  presentationFilter === value
                    ? "bg-white text-indigo-700"
                    : "bg-white/15 text-white hover:bg-white/25"
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {/* Atajos de teclado */}
          <div className="mt-4 flex gap-4 text-xs text-purple-100 font-medium">
            <span className="flex items-center gap-1">
              <kbd className="px-2 py-1 bg-white dark:bg-slate-900/20 rounded border border-white/10">
                ↑↓
              </kbd>{" "}
              Navegar
            </span>
            <span className="flex items-center gap-1">
              <kbd className="px-2 py-1 bg-white dark:bg-slate-900/20 rounded border border-white/10">
                Enter
              </kbd>{" "}
              Seleccionar
            </span>
            <span className="flex items-center gap-1">
              <kbd className="px-2 py-1 bg-white dark:bg-slate-900/20 rounded border border-white/10">
                Esc
              </kbd>{" "}
              Cerrar
            </span>
          </div>
        </div>

        {/* Lista de productos */}
        <div className="flex-1 overflow-y-auto p-4 bg-gray-50 dark:bg-slate-950">
          {isLoading ? (
            <div className="flex justify-center items-center h-64">
              <div className="flex flex-col items-center gap-3">
                <div className="animate-spin h-8 w-8 border-4 border-purple-500 border-t-transparent rounded-full"></div>
                <div className="text-gray-500 dark:text-slate-400 font-medium">
                  Cargando productos...
                </div>
              </div>
            </div>
          ) : visibleProducts.length === 0 ? (
            <div className="flex flex-col justify-center items-center h-64 text-gray-500 dark:text-slate-400">
              <FaSearch className="text-4xl text-gray-300 mb-3" />
              <p className="text-lg font-medium mb-1">
                No se encontraron productos
              </p>
              <p className="text-sm">Intenta con otra búsqueda</p>
            </div>
          ) : (
            <div className="grid gap-3">
              {visibleProducts.map((product, index) => (
                <div
                  key={product.id}
                  data-product-index={index}
                  className={`p-4 rounded-xl border transition-all duration-200 group ${
                    index === selectedIndex
                      ? "border-purple-500 bg-white dark:bg-slate-800 shadow-md ring-1 ring-purple-500 transform scale-[1.01]"
                      : "border-gray-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:border-purple-300 dark:hover:border-purple-700 hover:shadow-sm dark:hover:bg-slate-800"
                  }`}
                >
                  <div className="flex justify-between items-start">
                    <div className="flex-1">
                      <h3
                        className={`font-bold text-lg mb-1 ${
                          index === selectedIndex
                            ? "text-purple-700 dark:text-purple-300"
                            : "text-gray-800 dark:text-slate-100"
                        }`}
                      >
                        {product.name}
                      </h3>
                      <div className="flex flex-wrap gap-3 text-sm text-gray-600 dark:text-slate-300">
                        <span className="bg-gray-100 dark:bg-slate-800 px-2 py-0.5 rounded text-xs font-medium">
                          SKU: {product.sku}
                        </span>
                        {product.description && (
                          <span className="text-gray-500 dark:text-slate-400 truncate max-w-[300px]">
                            {product.description}
                          </span>
                        )}
                      </div>
                    </div>
                    <div className="text-right ml-4">
                      <div className="text-xs text-gray-500 dark:text-slate-400 uppercase tracking-wide mb-0.5">
                        {isWholesale ? "Precio mayorista" : "Precio minorista"}
                      </div>
                      <div className="text-xl font-bold text-green-600">
                        ${getCustomerProductPrice(product, customerType).toLocaleString("es-AR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                      </div>
                      <div
                        className={`text-xs font-medium mt-1 ${
                          (product.stock || 0) > 0
                            ? "text-blue-600"
                            : "text-red-600"
                        }`}
                      >
                        Bolsas cerradas: {product.stock || 0}
                      </div>
                      {hasBulkAvailability(product) && presentationFilter !== "bag" && (
                        <div className="text-xs font-medium text-amber-700 dark:text-amber-300">
                          Suelto: {(Number((product as Product & { loose_stock_grams?: number }).loose_stock_grams ?? 0) / 1000).toLocaleString("es-AR", { maximumFractionDigits: 3 })} kg
                        </div>
                      )}
                    </div>
                  </div>
                  <div className="mt-3 flex flex-wrap gap-2">
                    {hasBagStock(product) && presentationFilter !== "bulk" && (
                      <button
                        type="button"
                        onClick={() => handleSelectProduct(product, "bag")}
                        className="rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-blue-700"
                      >
                        Agregar bolsa
                      </button>
                    )}
                    {hasBulkAvailability(product) && presentationFilter !== "bag" && (
                      <button
                        type="button"
                        onClick={() => handleSelectProduct(product, "bulk")}
                        className="rounded-lg bg-amber-500 px-3 py-1.5 text-xs font-bold text-white hover:bg-amber-600"
                      >
                        Suelto · ${Number(isWholesale
                          ? product.bulk_price_mayorista
                          : product.bulk_price_minorista
                        ).toLocaleString("es-AR", { minimumFractionDigits: 2 })}/kg
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
      {bulkProduct && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-950/60 p-4">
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
                onClick={confirmBulkSale}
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
