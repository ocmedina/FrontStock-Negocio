"use client";

import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import Link from "next/link";
import { supabase } from "@/lib/supabaseClient";
import { User } from "@supabase/supabase-js";
import { formatCurrency } from "@/lib/numberFormat";
import toast from "react-hot-toast";
import { FaUser, FaShoppingCart, FaMoneyBillWave, FaSearch, FaPrint, FaCog } from "react-icons/fa";
import { useVoucher } from "@/hooks/useVoucher";

import {
  Customer,
  Supplier,
  SaleTab,
  Product,
  CartItem,
  ReferralDiscount,
} from "./types";
import ProductSearch from "./components/ProductSearch";
import PaymentModal from "./components/PaymentModal";
import ProductSearchModal from "./components/ProductSearchModal";
import CartList from "./components/CartList";
import SaleTabs from "./components/SaleTabs";
import ShortcutsBar from "./components/ShortcutsBar";
import { getAppliedPromotion } from "@/lib/promotions";
import { useRegister } from "@/hooks/useRegister";
import { useBranch } from "@/contexts/BranchContext";
import ActiveRegisterBadge from "@/components/ActiveRegisterBadge";
import QuickShiftAction from "./components/QuickShiftAction";
import TerminalPrinterModal from "./components/TerminalPrinterModal";
import SaleTicketModal from "../components/SaleTicketModal";
import { useRealtimeProductStock } from "@/hooks/useRealtimeProductStock";
import { useGlobalBarcodeScanner } from "@/hooks/useGlobalBarcodeScanner";
import { getTerminalPrinterSettings } from "@/lib/printerSettings";
import ReferralBadge from "@/components/ReferralBadge";
import { linkReferral } from "@/app/actions/referralActions";
import { getCustomerProductPrice, isWholesaleCustomer } from "./pricing";
import { cacheOfflineSnapshot, loadOfflineSnapshot, toOfflineJson } from "@/lib/offlineStorage";
import { loadBranchProducts } from "@/lib/offlineCatalog";
import { submitOfflineOperation } from "@/lib/offlineSync";

function findDefaultCustomer(customers: Customer[]) {
  return (
    customers.find(
      (customer) =>
        customer.full_name.trim().toLowerCase() === "consumidor final"
    ) ||
    customers.find(
      (customer) =>
        customer.customer_type === "minorista" &&
        customer.full_name.trim().toLowerCase().includes("consumidor final")
    ) ||
    null
  );
}

export default function NewSalePage() {
  const { activeRegister } = useRegister();
  const { activeBranch } = useBranch();
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [currentUser, setCurrentUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(false);
  const [completedSaleId, setCompletedSaleId] = useState<string | null>(null);
  const [showTicketModal, setShowTicketModal] = useState(false);
  const [isPrinterModalOpen, setIsPrinterModalOpen] = useState(false);
  // Sistema de pestañas
  const [tabs, setTabs] = useState<SaleTab[]>([
    {
      id: 1,
      name: "Venta 1",
      selectedCustomer: null,
      cart: [],
      total: 0,
      amountPaid: "",
      paymentMethod: "efectivo",
      useMixedPayment: false,
      paymentMethods: [
        { method: "efectivo", amount: "" },
        { method: "transferencia", amount: "" },
      ],
      showPaymentPanel: false,
      payToSupplier: false,
      selectedSupplierId: null,
      voucherTypeId: "FB",
      pointOfSale: 1,
      observations: "",
      referralDiscount: null,
      applyReferralDiscount: true,
    },
  ]);
  const [activeTabId, setActiveTabId] = useState(1);
  const [nextTabId, setNextTabId] = useState(2);
  const [editingTabId, setEditingTabId] = useState<number | null>(null);
  const [editingTabName, setEditingTabName] = useState("");
  const [showProductSearchModal, setShowProductSearchModal] = useState(false);
  const [customerQuery, setCustomerQuery] = useState("");
  const [isCustomerMenuOpen, setIsCustomerMenuOpen] = useState(false);

  // Obtener la pestaña activa
  const activeTab = tabs.find((tab) => tab.id === activeTabId) || tabs[0];

  // Aliases para mantener compatibilidad con el código existente
  const selectedCustomer = activeTab.selectedCustomer;
  const cart = activeTab.cart;
  const total = activeTab.total;
  const amountPaid = activeTab.amountPaid;
  const paymentMethod = activeTab.paymentMethod;
  const useMixedPayment = activeTab.useMixedPayment;
  const paymentMethods = activeTab.paymentMethods;
  const showPaymentPanel = activeTab.showPaymentPanel;
  const payToSupplier = activeTab.payToSupplier;
  const selectedSupplierId = activeTab.selectedSupplierId;
  const referralDiscount = activeTab.referralDiscount ?? null;
  const applyReferralDiscount = activeTab.applyReferralDiscount ?? true;

  const selectedVoucherId = activeTab.voucherTypeId || "FB";

  const mappedCartItemsForCalculation = useMemo(() => {
    return cart.map((item) => {
      const price =
        item.customPrice !== undefined
          ? item.customPrice
          : item.salePresentation === "bulk"
            ? Number(isWholesaleCustomer(selectedCustomer?.customer_type)
              ? item.bulk_price_mayorista
              : item.bulk_price_minorista) || 0
            : getCustomerProductPrice(item, selectedCustomer?.customer_type);
      return {
        price,
        quantity: item.salePresentation === "bulk"
          ? Number(item.bulkWeightGrams ?? 0) / 1000
          : item.quantity,
        taxRateVal: item.taxRateVal !== undefined ? item.taxRateVal : 21.00,
        taxRateId: item.taxRateId !== undefined ? item.taxRateId : 1,
      };
    });
  }, [cart, selectedCustomer]);

  const {
    voucherTypes,
    taxRates,
    companySettings,
    calculations,
    activeVoucherType,
  } = useVoucher(selectedVoucherId, mappedCartItemsForCalculation);

  // Funciones para actualizar el estado de la pestaña activa
  const updateActiveTab = (updates: Partial<SaleTab>) => {
    setTabs((prevTabs) =>
      prevTabs.map((tab) =>
        tab.id === activeTabId ? { ...tab, ...updates } : tab
      )
    );
  };

  const setSelectedCustomer = (customer: Customer | null) => {
    const customerChanged = activeTab.selectedCustomer?.id !== customer?.id;
    updateActiveTab({
      selectedCustomer: customer,
      // Evita que precios manuales de otro cliente tapen la tarifa del nuevo.
      ...(customerChanged
        ? { cart: activeTab.cart.map(({ customPrice: _customPrice, ...item }) => item) }
        : {}),
      referralDiscount: null,
      applyReferralDiscount: true,
    });
  };

  // Estado de deuda unificada en cuenta corriente en tiempo real
  const [customerDebtInfo, setCustomerDebtInfo] = useState<{
    ordersDebt: number;
    salesDebt: number;
    totalDebt: number;
    pendingCount: number;
    loading: boolean;
  }>({ ordersDebt: 0, salesDebt: 0, totalDebt: 0, pendingCount: 0, loading: false });

  useEffect(() => {
    if (!selectedCustomer?.id || selectedCustomer.full_name === "Consumidor Final") {
      setCustomerDebtInfo({ ordersDebt: 0, salesDebt: 0, totalDebt: 0, pendingCount: 0, loading: false });
      return;
    }

    let isMounted = true;
    setCustomerDebtInfo((prev) => ({ ...prev, loading: true }));

    async function fetchCustomerDebt() {
      try {
        const [ordersRes, salesRes] = await Promise.all([
          supabase
            .from("orders")
            .select("amount_pending")
            .eq("customer_id", selectedCustomer!.id)
            .gt("amount_pending", 0)
            .neq("status", "cancelado"),
          (supabase as any)
            .from("sales")
            .select("amount_pending, is_cancelled")
            .eq("customer_id", selectedCustomer!.id)
            .gt("amount_pending", 0),
        ]);

        if (!isMounted) return;

        const orders = ordersRes.data || [];
        const ordersDebt = orders.reduce(
          (sum, o: any) => sum + Number(o.amount_pending || 0),
          0
        );

        let validSales = (salesRes.data || []) as any[];
        if (!salesRes.error && validSales.length > 0) {
          validSales = validSales.filter((s) => !s.is_cancelled);
        }

        const salesDebt = validSales.reduce(
          (sum, s: any) => sum + Number(s.amount_pending || 0),
          0
        );
        const totalDebt = ordersDebt + salesDebt;
        const pendingCount = orders.length + validSales.length;

        setCustomerDebtInfo({
          ordersDebt,
          salesDebt,
          totalDebt,
          pendingCount,
          loading: false,
        });
      } catch (e) {
        if (isMounted) {
          setCustomerDebtInfo((prev) => ({ ...prev, loading: false }));
        }
      }
    }

    fetchCustomerDebt();

    return () => {
      isMounted = false;
    };
  }, [selectedCustomer?.id]);

  const setCart = (cart: CartItem[]) => {
    updateActiveTab({ cart });
  };

  const setTotal = (total: number) => {
    updateActiveTab({ total });
  };

  const setAmountPaid = (amountPaid: string) => {
    updateActiveTab({ amountPaid });
  };

  const setPaymentMethod = (paymentMethod: string) => {
    updateActiveTab({ paymentMethod });
  };

  const setUseMixedPayment = (useMixedPayment: boolean) => {
    updateActiveTab({ useMixedPayment });
  };

  const setPaymentMethodsState = (
    paymentMethods: Array<{ method: string; amount: string }>
  ) => {
    updateActiveTab({ paymentMethods });
  };

  const setShowPaymentPanel = (showPaymentPanel: boolean) => {
    updateActiveTab({ showPaymentPanel });
  };

  const setPayToSupplier = (payToSupplier: boolean) => {
    updateActiveTab({ payToSupplier });
  };

  const setSelectedSupplierId = (selectedSupplierId: string | null) => {
    updateActiveTab({ selectedSupplierId });
  };

  const setReferralDiscount = (referralDiscount: ReferralDiscount | null) => {
    updateActiveTab({ referralDiscount });
  };

  const setApplyReferralDiscount = (applyReferralDiscount: boolean) => {
    updateActiveTab({ applyReferralDiscount });
  };

  const handleApplyReferralCode = async (code: string) => {
    if (!selectedCustomer) return false;
    const result = await linkReferral(code, selectedCustomer.id);
    if (!result.success) return false;

    const linked = result.referral as {
      id: string;
      referral_code: string;
      referred_discount_percent: number;
    };
    setReferralDiscount({
      id: linked.id,
      referral_code: linked.referral_code,
      discount_percent: Number(linked.referred_discount_percent),
      role: "referred",
    });
    setApplyReferralDiscount(true);
    if (paymentMethod !== "cuenta_corriente" && !useMixedPayment) {
      setAmountPaid(
        (total * (1 - Number(linked.referred_discount_percent) / 100)).toFixed(2)
      );
    }
    toast.success(`Descuento de ${linked.referred_discount_percent}% aplicado`);
    return true;
  };

  // Funciones para manejo de pestañas
  const addNewTab = () => {
    const defaultCustomer = findDefaultCustomer(customers);

    const newTab: SaleTab = {
      id: nextTabId,
      name: `Venta ${nextTabId}`,
      selectedCustomer: defaultCustomer,
      cart: [],
      total: 0,
      amountPaid: "",
      paymentMethod: "efectivo",
      useMixedPayment: false,
      paymentMethods: [
        { method: "efectivo", amount: "" },
        { method: "transferencia", amount: "" },
      ],
      showPaymentPanel: false,
      payToSupplier: false,
      selectedSupplierId: null,
      voucherTypeId: "FB",
      pointOfSale: 1,
      observations: "",
      referralDiscount: null,
      applyReferralDiscount: true,
    };

    setTabs([...tabs, newTab]);
    setActiveTabId(nextTabId);
    setNextTabId(nextTabId + 1);
    toast.success(`📋 Nueva venta creada`);
  };

  const closeTab = (tabId: number) => {
    if (tabs.length === 1) {
      toast.error("Debe haber al menos una venta abierta");
      return;
    }

    const tabToClose = tabs.find((t) => t.id === tabId);
    if (tabToClose && tabToClose.cart.length > 0) {
      if (!confirm("¿Cerrar esta venta? Se perderán los productos cargados.")) {
        return;
      }
    }

    const newTabs = tabs.filter((tab) => tab.id !== tabId);
    setTabs(newTabs);

    if (activeTabId === tabId) {
      setActiveTabId(newTabs[0].id);
    }
    toast.success("📋 Venta cerrada");
  };

  const startEditingTab = (tabId: number, currentName: string) => {
    setEditingTabId(tabId);
    setEditingTabName(currentName);
  };

  const saveTabName = (tabId: number) => {
    if (editingTabName.trim()) {
      setTabs((prevTabs) =>
        prevTabs.map((tab) =>
          tab.id === tabId ? { ...tab, name: editingTabName.trim() } : tab
        )
      );
      toast.success("✏️ Nombre actualizado");
    }
    setEditingTabId(null);
    setEditingTabName("");
  };

  const cancelEditingTab = () => {
    setEditingTabId(null);
    setEditingTabName("");
  };

  useEffect(() => {
    async function loadInitialData() {
      try {
        const {
          data: { session },
          error: sessionError,
        } = await supabase.auth.getSession();
        if (sessionError) throw sessionError;
        setCurrentUser(session?.user ?? null);
        const userId = session?.user.id;

        let customersData: Customer[] = [];
        let suppliersData: Supplier[] = [];
        try {
          const [customersResult, suppliersResult] = await Promise.all([
            supabase
              .from("customers")
              .select("*")
              .eq("is_active", true)
              .order("full_name"),
            supabase
              .from("suppliers")
              .select("*")
              .eq("is_active", true)
              .order("name"),
          ]);
          if (customersResult.error) throw customersResult.error;
          if (suppliersResult.error) throw suppliersResult.error;

          customersData = (customersResult.data ?? []) as Customer[];
          suppliersData = (suppliersResult.data ?? []).map((supplier: any) => ({
            id: supplier.id,
            name: supplier.name,
            debt: supplier.debt || supplier.balance || supplier.total_debt || 0,
          }));
          if (userId) {
            await Promise.all([
              cacheOfflineSnapshot(userId, "customers", customersData),
              cacheOfflineSnapshot(userId, "suppliers", suppliersData),
            ]);
          }
        } catch (dataError) {
          const canUseCache = !navigator.onLine || dataError instanceof TypeError;
          if (!userId || !canUseCache) throw dataError;
          const [cachedCustomers, cachedSuppliers] = await Promise.all([
            loadOfflineSnapshot<Customer[]>(userId, "customers"),
            loadOfflineSnapshot<Supplier[]>(userId, "suppliers"),
          ]);
          if (!cachedCustomers || !cachedSuppliers) throw dataError;
          customersData = cachedCustomers;
          suppliersData = cachedSuppliers;
          toast("Usando los datos guardados en este dispositivo", { icon: "📴" });
        }

        setCustomers(customersData);
        setSelectedCustomer(findDefaultCustomer(customersData));
        setSuppliers(suppliersData);

        // Pre-cargar desde Lista de Precios si existe en sessionStorage
        const storedPriceList = sessionStorage.getItem("load_price_list");
        if (storedPriceList) {
          try {
            const priceListData = JSON.parse(storedPriceList);
            sessionStorage.removeItem("load_price_list");

            let targetCustomer = priceListData.customer;
            if (!targetCustomer && priceListData.customer_id && customersData) {
              targetCustomer = customersData.find(
                (c) => c.id === priceListData.customer_id
              );
            }
            if (targetCustomer) {
              setSelectedCustomer(targetCustomer);
            }

            if (priceListData.items && priceListData.items.length > 0) {
              const isMayorista = isWholesaleCustomer(targetCustomer?.customer_type);
              const cartItems: CartItem[] = priceListData.items
                .filter((item: any) => item.product !== null)
                .map((item: any) => {
                  const prod = item.product;
                  const customPrice = isMayorista
                    ? item.custom_price_mayorista
                    : item.custom_price_minorista;
                  return {
                    ...prod,
                    quantity: 1,
                    customPrice,
                  };
                });
              setCart(cartItems);
              toast.success(
                `📋 ${cartItems.length} productos cargados desde la lista "${priceListData.name}"`
              );
            }
          } catch (e) {
            console.error("Error al precargar lista de precios:", e);
          }
        }
      } catch (error) {
        console.error("Error cargando datos iniciales:", error);
        toast.error("Error al cargar los datos");
      }
    }
    loadInitialData();
  }, []);

  const prevCustomerIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (!selectedCustomer) return;
    if (prevCustomerIdRef.current === selectedCustomer.id) return;
    prevCustomerIdRef.current = selectedCustomer.id;

    const companyIva = companySettings?.business_iva_condition || "Responsable Inscripto";
    const customerIva = (selectedCustomer as any)?.iva_condition || "Consumidor Final";

    let defaultVoucher = "FB";
    if (companyIva === "Responsable Inscripto") {
      if (customerIva === "Responsable Inscripto") {
        defaultVoucher = "FA";
      } else {
        defaultVoucher = "FB";
      }
    } else {
      defaultVoucher = "FC";
    }

    updateActiveTab({ voucherTypeId: defaultVoucher });
  }, [selectedCustomer, companySettings]);

  const calculatedTotal = useMemo(() => {
    const rawTotal = cart.reduce((sum, item) => {
      const price =
        item.customPrice !== undefined
          ? item.customPrice
          : item.salePresentation === "bulk"
            ? Number(isWholesaleCustomer(selectedCustomer?.customer_type)
              ? item.bulk_price_mayorista
              : item.bulk_price_minorista) || 0
            : getCustomerProductPrice(item, selectedCustomer?.customer_type);
      const quantity = item.salePresentation === "bulk"
        ? Number(item.bulkWeightGrams ?? 0) / 1000
        : item.quantity;
      return sum + price * quantity;
    }, 0);

    if (referralDiscount && applyReferralDiscount && rawTotal > 0) {
      const discountAmount = (rawTotal * referralDiscount.discount_percent) / 100;
      return Math.max(0, Math.round((rawTotal - discountAmount) * 100) / 100);
    }

    return rawTotal;
  }, [cart, selectedCustomer, referralDiscount, applyReferralDiscount]);

  useEffect(() => {
    if (!selectedCustomer) {
      setTotal(0);
      return;
    }

    setTotal(calculatedTotal);

    if (!useMixedPayment) {
      if (paymentMethod !== "cuenta_corriente") {
        setAmountPaid(calculatedTotal.toFixed(2));
      } else {
        setAmountPaid("0");
      }
    }
  }, [calculatedTotal, selectedCustomer, paymentMethod, useMixedPayment, activeTabId]);

  // Funciones para manejo de pagos mixtos
  const handleAddPaymentMethod = () => {
    setPaymentMethodsState([
      ...paymentMethods,
      { method: "efectivo", amount: "" },
    ]);
  };

  const handleRemovePaymentMethod = (index: number) => {
    if (paymentMethods.length > 1) {
      setPaymentMethodsState(paymentMethods.filter((_, i) => i !== index));
    }
  };

  const handleUpdatePaymentMethod = (
    index: number,
    field: "method" | "amount",
    value: string
  ) => {
    const updated = [...paymentMethods];
    // Asegurar que el índice existe
    if (!updated[index]) {
      updated[index] = { method: "efectivo", amount: "" };
    }
    updated[index][field] = value;
    setPaymentMethodsState(updated);
  };

  const getTotalPaidFromMixed = () => {
    return paymentMethods.reduce(
      (sum, pm) => sum + (parseFloat(pm.amount) || 0),
      0
    );
  };

  const handleAddProduct = useCallback(
    (
      productToAdd: Product,
      presentation: "bag" | "bulk" = "bag",
      bulkWeightGrams?: number
    ) => {
      if (!selectedCustomer) {
        toast.error("Por favor, selecciona un cliente.");
        return;
      }

      if (presentation === "bulk") {
        if (!productToAdd.sells_by_weight || !bulkWeightGrams || bulkWeightGrams <= 0) {
          toast.error("El producto no está configurado para venta por peso.");
          return;
        }
        const pricePerKg = Number(isWholesaleCustomer(selectedCustomer.customer_type)
          ? productToAdd.bulk_price_mayorista
          : productToAdd.bulk_price_minorista);
        const bulkItem: CartItem = {
          ...productToAdd,
          cartLineId: crypto.randomUUID(),
          salePresentation: "bulk",
          bulkWeightGrams,
          quantity: 1,
          customPrice: Number.isFinite(pricePerKg) ? pricePerKg : 0,
          taxRateId: 1,
          taxRateVal: 21,
        };
        setCart([...cart, bulkItem]);
        toast.success(`${(bulkWeightGrams / 1000).toLocaleString("es-AR")} kg agregado al carrito`);
        return;
      }

      const existingItem = cart.find((item) =>
        item.id === productToAdd.id && item.salePresentation !== "bulk"
      );

      if (existingItem) {
        if (existingItem.quantity < (productToAdd.stock || 0)) {
          setCart(
            cart.map((item) =>
              item === existingItem
                ? { ...item, quantity: item.quantity + 1 }
                : item
            )
          );
          toast.success("Cantidad actualizada");
        } else {
          toast.error("No hay más stock disponible para este producto.");
        }
      } else {
        if ((productToAdd.stock || 0) > 0) {
          setCart([...cart, {
            ...productToAdd,
            cartLineId: crypto.randomUUID(),
            salePresentation: "bag",
            quantity: 1,
            taxRateId: 1,
            taxRateVal: 21.00,
          }]);
          toast.success("Producto agregado al carrito");
        } else {
          toast.error("Este producto no tiene stock.");
        }
      }
    },
    [cart, selectedCustomer]
  );

  // Escáner de código de barras global por hardware (pistola USB / Bluetooth)
  const handleBarcodeScanned = useCallback(
    async (barcode: string) => {
      try {
        const cleanCode = barcode.trim();
        if (!activeBranch) return;
        const branchProducts = await loadBranchProducts(activeBranch.id);
        const exactMatch = branchProducts.find(
          (product) => product.sku.toLowerCase() === cleanCode.toLowerCase()
        );

        if (exactMatch) {
          handleAddProduct(exactMatch);
          toast.success(`✓ ${exactMatch.name} escaneado`, { id: `scan-${cleanCode}` });
          return;
        }

        const normalizedCode = cleanCode.toLowerCase();
        const availableProducts = branchProducts
          .filter((product) =>
            product.stock > 0 &&
            (product.sku.toLowerCase().includes(normalizedCode) ||
              product.name.toLowerCase().includes(normalizedCode))
          )
          .slice(0, 2);

        if (availableProducts.length === 1) {
          handleAddProduct(availableProducts[0]);
          toast.success(`✓ ${availableProducts[0].name} escaneado`, { id: `scan-${cleanCode}` });
        } else if (availableProducts.length > 1) {
          toast.error(`Hay varios productos con "${cleanCode}"; búscalo en la lista`, { id: `scan-err-${cleanCode}` });
        } else {
          toast.error(`Código de barras "${cleanCode}" no encontrado en esta sucursal`, { id: `scan-err-${cleanCode}` });
        }
      } catch (err) {
        console.error("[BarcodeScanner] Error buscando producto:", err);
      }
    },
    [activeBranch, handleAddProduct]
  );

  useGlobalBarcodeScanner({
    onScan: handleBarcodeScanned,
    enabled: true,
  });

  // Sincronización de Stock en Tiempo Real entre terminales para la sucursal activa
  useRealtimeProductStock({
    branchId: activeBranch?.id,
    onProductUpdate: (updatedProduct) => {
      setTabs((prevTabs) =>
        prevTabs.map((tab) => ({
          ...tab,
          cart: tab.cart.map((item) => {
            if (item.id === updatedProduct.id) {
              const isBulk = item.salePresentation === "bulk";
              const availableGrams =
                Number(updatedProduct.loose_stock_grams ?? 0) +
                updatedProduct.stock * Number(updatedProduct.bag_weight_grams ?? item.bag_weight_grams ?? 0);
              const isInsufficient = isBulk
                ? Number(item.bulkWeightGrams ?? 0) > availableGrams
                : updatedProduct.stock < item.quantity;
              if (isInsufficient) {
                toast(
                  isBulk
                    ? `⚠️ Otra caja acaba de vender "${item.name}". Stock suelto restante: ${(availableGrams / 1000).toLocaleString("es-AR")} kg`
                    : `⚠️ Otra caja acaba de vender "${item.name}". Stock restante: ${updatedProduct.stock}`,
                  { icon: "⚠️", id: `stock-warn-${item.id}` }
                );
              }
              return {
                ...item,
                stock: updatedProduct.stock,
                loose_stock_grams: updatedProduct.loose_stock_grams ?? item.loose_stock_grams,
                bag_weight_grams: updatedProduct.bag_weight_grams ?? item.bag_weight_grams,
                bulk_price_minorista: updatedProduct.bulk_price_minorista ?? item.bulk_price_minorista,
                bulk_price_mayorista: updatedProduct.bulk_price_mayorista ?? item.bulk_price_mayorista,
              };
            }
            return item;
          }),
        }))
      );
    },
  });

  const filteredCustomers = useMemo(() => {
    const query = customerQuery.trim().toLowerCase();
    if (!query) return customers;
    return customers.filter((customer) =>
      customer.full_name?.toLowerCase().includes(query)
    );
  }, [customers, customerQuery]);

  const handleUpdateQuantity = (productId: string, delta: number) => {
    setCart(
      cart.map((item) => {
        if ((item.cartLineId ?? item.id) === productId) {
          if (item.salePresentation === "bulk") {
            const nextWeight = Number(item.bulkWeightGrams ?? 0) + delta * 100;
            if (nextWeight <= 0) return item;
            return { ...item, bulkWeightGrams: nextWeight };
          }
          const newQuantity = item.quantity + delta;
          if (newQuantity <= 0) return item;
          if (newQuantity > (item.stock || 0)) {
            toast.error("No hay suficiente stock");
            return item;
          }
          return { ...item, quantity: newQuantity };
        }
        return item;
      })
    );
  };

  const handleRemoveFromCart = (productId: string) => {
    setCart(cart.filter((item) => (item.cartLineId ?? item.id) !== productId));
    toast.success("Producto eliminado");
  };

  const handleUpdateCustomPrice = (productId: string, newPrice: string) => {
    if (newPrice === "") {
      setCart(
        cart.map((item) =>
          (item.cartLineId ?? item.id) === productId ? { ...item, customPrice: 0 } : item
        )
      );
      return;
    }

    const priceValue = parseFloat(newPrice);
    if (isNaN(priceValue) || priceValue < 0) return;

    setCart(
      cart.map((item) =>
        (item.cartLineId ?? item.id) === productId ? { ...item, customPrice: priceValue } : item
      )
    );
  };

  const handleUpdateTaxRate = (productId: string, taxRateId: number, taxRateVal: number) => {
    setCart(
      cart.map((item) =>
        (item.cartLineId ?? item.id) === productId ? { ...item, taxRateId, taxRateVal } : item
      )
    );
  };

  const handleFinalizeSale = useCallback(async () => {
    if (!selectedCustomer || cart.length === 0 || !currentUser?.id) {
      toast.error("Faltan datos para completar la venta.");
      return;
    }

    const paid = useMixedPayment
      ? getTotalPaidFromMixed()
      : parseFloat(amountPaid) || 0;

    if (paid < 0) {
      toast.error("El monto pagado no puede ser negativo.");
      return;
    }

    if (paid > total) {
      const confirmOverpay = window.confirm(
        `El monto pagado (${formatCurrency(
          paid
        )}) es mayor al total (${formatCurrency(total)}). ¿Deseas continuar?`
      );
      if (!confirmOverpay) return;
    }

    // Validar stock disponible considerando unidades vendidas + unidades de regalo por promoción
    for (const item of cart) {
      const isLegacyLooseProduct =
        item.name.toLowerCase().includes("alimento suelto") ||
        item.name.toLowerCase().includes("alimento a granel") ||
        ["SUELTO", "GRANEL"].includes(item.sku?.toUpperCase() || "");

      if (item.salePresentation === "bulk") {
        const availableGrams =
          Number(item.loose_stock_grams ?? 0) +
          Number(item.stock ?? 0) * Number(item.bag_weight_grams ?? 0);
        if (Number(item.bulkWeightGrams ?? 0) > availableGrams) {
          toast.error(
            `⚠️ Stock suelto insuficiente para "${item.name}". Disponible: ${(availableGrams / 1000).toLocaleString("es-AR", { maximumFractionDigits: 3 })} kg.`
          );
          setLoading(false);
          return;
        }
      } else if (!isLegacyLooseProduct) {
        const promo = getAppliedPromotion(item.quantity, item);
        const giftQty = promo?.totalGiftQuantity || 0;

        if (giftQty > 0) {
          const totalStockNeeded = item.quantity + giftQty;
          if (item.stock < totalStockNeeded) {
            toast.error(
              `⚠️ Stock insuficiente para las unidades de regalo de "${item.name}". Stock disponible: ${item.stock}, Requerido total: ${totalStockNeeded} (${item.quantity} compradas + ${giftQty} de regalo).`
            );
            setLoading(false);
            return;
          }
        } else if (item.stock < item.quantity) {
          toast.error(
            `⚠️ Stock insuficiente para "${item.name}". Stock disponible: ${item.stock}, Requerido: ${item.quantity}.`
          );
          setLoading(false);
          return;
        }
      }
    }

    setLoading(true);

    try {
      // Timestamp en zona horaria Argentina para mantener consistencia con reportes
      const now = new Date();
      const argentinaTime = new Date(
        now.toLocaleString("en-US", {
          timeZone: "America/Argentina/Buenos_Aires",
        })
      );

      // Calculate per-item details for the database transaction
      const saleItemsPayload = cart.map((item) => {
        const itemPrice =
          item.customPrice !== undefined
            ? item.customPrice
            : item.salePresentation === "bulk"
              ? Number(isWholesaleCustomer(selectedCustomer?.customer_type)
                ? item.bulk_price_mayorista
                : item.bulk_price_minorista) || 0
              : getCustomerProductPrice(item, selectedCustomer?.customer_type);
               
        const isBulk = item.salePresentation === "bulk";
        const qty = isBulk ? 1 : item.quantity;
        const quantityForPrice = isBulk
          ? Number(item.bulkWeightGrams ?? 0) / 1000
          : qty;
        const round = (num: number) => Math.round((num + Number.EPSILON) * 100) / 100;
        const appliedPromo = isBulk ? null : getAppliedPromotion(qty, item);
        
        return {
          product_id: item.id,
          quantity: qty,
          sale_presentation: item.salePresentation ?? "bag",
          bulk_weight_grams: isBulk ? item.bulkWeightGrams : null,
          price: itemPrice,
          tax_rate_id: 1, // default tax rate ID
          subtotal_neto: round(itemPrice * quantityForPrice),
          iva_amount: 0,
          promotion: appliedPromo || { applied: false },
        };
      });

      const mixedPaymentPayload = useMixedPayment
        ? paymentMethods
            .map((pm) => ({
              method: pm.method,
              amount: parseFloat(pm.amount) || 0,
            }))
            .filter((pm) => pm.amount > 0)
        : [];

      const requestId = crypto.randomUUID();
      const salePayload = {
          p_customer_id: selectedCustomer.id,
          p_profile_id: currentUser.id,
          p_total_amount: total,
          p_payment_method: paymentMethod,
          p_amount_paid: paid,
          p_created_at: argentinaTime.toISOString(),
          p_items: saleItemsPayload,
          p_use_mixed_payment: useMixedPayment,
          p_payment_methods: mixedPaymentPayload,
          p_pay_to_supplier: payToSupplier,
          p_selected_supplier_id: selectedSupplierId,
          p_customer_full_name: selectedCustomer.full_name,
          p_voucher_type_id: "FB",
          p_point_of_sale: activeRegister?.point_of_sale || parseInt(companySettings?.business_point_of_sale || "1") || 1,
          p_observations: null,
          p_subtotal_neto: total,
          p_iva_amount: 0,
          p_iva_breakdown: [],
          p_register_id: activeRegister?.id || null,
          p_branch_id: activeBranch?.id || null,
          ...(referralDiscount && applyReferralDiscount
            ? {
                referral_discount_id: referralDiscount.id,
                referral_discount_role: referralDiscount.role,
              }
            : {}),
      };
      const submission = await submitOfflineOperation({
        id: requestId,
        userId: currentUser.id,
        branchId: activeBranch?.id ?? null,
        type: "sale",
        payload: toOfflineJson(salePayload),
      });

      const txResult = (submission.data || {}) as {
        sale_id?: string;
        new_supplier_debt?: number | null;
      };

      const newSupplierDebt = txResult.new_supplier_debt;

      if (referralDiscount && applyReferralDiscount) {
        setReferralDiscount(null);
      }

      // No longer auto-generating background invoices from Nueva Venta.
      // Generation is managed manually from the Invoices registry page.

      if (submission.queued) {
        toast.success("Venta guardada en este dispositivo. Queda pendiente de sincronización y validación de stock.");
      } else if (payToSupplier && selectedSupplierId && paid > 0 && newSupplierDebt !== undefined && newSupplierDebt !== null) {
        if (newSupplierDebt > 0) {
          toast.success(
            `¡Venta registrada! Pagado ${formatCurrency(
              paid
            )} a proveedor. Deuda restante: ${formatCurrency(newSupplierDebt)}`
          );
        } else if (newSupplierDebt === 0) {
          toast.success(
            `¡Venta registrada! Deuda con proveedor saldada completamente (${formatCurrency(
              paid
            )})`
          );
        } else {
          toast.success(
            `¡Venta registrada! Deuda saldada. Crédito a favor: ${formatCurrency(
              Math.abs(newSupplierDebt)
            )}`
          );
        }
      } else {
        // Gestión de ticket por puesto
        const saleIdCreated = txResult.sale_id;
        if (saleIdCreated) {
          setCompletedSaleId(saleIdCreated);
          const printerCfg = getTerminalPrinterSettings(activeRegister?.id);
          if (printerCfg.autoPrintAfterSale) {
            setShowTicketModal(true);
            toast.success("¡Venta registrada! Abriendo ticket...");
          } else {
            toast.success(
              (t) => (
                <div className="flex items-center justify-between gap-3">
                  <span>¡Venta registrada!</span>
                  <button
                    onClick={() => {
                      toast.dismiss(t.id);
                      setShowTicketModal(true);
                    }}
                    className="px-2.5 py-1 bg-white dark:bg-slate-800 text-indigo-600 dark:text-indigo-400 font-black text-xs rounded-lg shadow-2xs hover:bg-slate-50 flex items-center gap-1 border border-indigo-200 dark:border-indigo-800"
                  >
                    <FaPrint size={10} /> Imprimir Ticket
                  </button>
                </div>
              ),
              { duration: 5000 }
            );
          }
        } else {
          toast.success("¡Venta registrada exitosamente!");
        }
      }

      // Si hay solo una pestaña, resetear su contenido
      if (tabs.length === 1) {
        setCart([]);
        setAmountPaid("");
        setPaymentMethod("efectivo");
        setUseMixedPayment(false);
        setPaymentMethodsState([
          { method: "efectivo", amount: "" },
          { method: "transferencia", amount: "" },
        ]);
        const consumerFinal = customers.find(
          (c) => c.full_name === "Consumidor Final"
        );
        if (consumerFinal) setSelectedCustomer(consumerFinal);
      } else {
        // Si hay múltiples pestañas, cerrar la actual
        closeTab(activeTabId);
      }
    } catch (error: any) {
      console.error("Error al finalizar venta:", error);
      toast.error(
        `Error al registrar la venta: ${error.message || "Error desconocido"}`
      );
    } finally {
      setLoading(false);
      setShowPaymentPanel(false); // Cerrar el panel después de finalizar
    }
  }, [
    selectedCustomer,
    cart,
    currentUser,
    useMixedPayment,
    getTotalPaidFromMixed,
    amountPaid,
    total,
    paymentMethod,
    paymentMethods,
    customers,
    payToSupplier,
    selectedSupplierId,
    tabs,
    activeTabId,
    closeTab,
    selectedVoucherId,
    companySettings,
    calculations,
    activeVoucherType,
    activeRegister,
    referralDiscount,
    applyReferralDiscount,
  ]);

  // Atajos de teclado F10, F12, F2 y Ctrl+T

  // Atajos de teclado F10, F12, F2 y Ctrl+T
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // No procesar atajos si se está editando el nombre de una pestaña
      if (editingTabId !== null) {
        return;
      }

      // F10: Abrir modal de búsqueda de productos
      if (e.key === "F10") {
        e.preventDefault();
        setShowProductSearchModal(true);
        toast.success("🔍 Buscador de productos abierto", { duration: 1500 });
        return;
      }

      // F9: Nueva pestaña de venta
      if (e.key === "F9") {
        e.preventDefault();
        addNewTab();
        return;
      }

      // F8: Cerrar pestaña actual
      if (e.key === "F8") {
        e.preventDefault();
        if (tabs.length > 1) {
          closeTab(activeTabId);
        } else {
          toast.error("Debe haber al menos una venta abierta");
        }
        return;
      }

      // F12: Abrir/cerrar panel de pago (solo si hay productos en el carrito)
      if (e.key === "F12") {
        e.preventDefault();
        if (cart.length > 0 && selectedCustomer) {
          setShowPaymentPanel(!showPaymentPanel);
          if (!showPaymentPanel) {
            toast.success("💳 Panel de pago abierto (F2 para confirmar)", {
              duration: 2000,
            });
            // Enfocar el campo de monto pagado después de un momento
            setTimeout(() => {
              const amountInput = document.getElementById("amountPaid");
              if (amountInput) amountInput.focus();
            }, 100);
          }
        } else if (cart.length === 0) {
          toast.error("⚠️ Agrega productos al carrito primero");
        } else if (!selectedCustomer) {
          toast.error("⚠️ Selecciona un cliente primero");
        }
      }

      // F2: Confirmar venta (solo si el panel de pago está abierto)
      if (e.key === "F2") {
        e.preventDefault();
        if (showPaymentPanel && cart.length > 0 && !loading) {
          handleFinalizeSale();
        } else if (!showPaymentPanel) {
          toast.error("⚠️ Presiona F12 para abrir el panel de pago");
        }
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [
    cart,
    selectedCustomer,
    showPaymentPanel,
    loading,
    handleFinalizeSale,
    tabs,
    activeTabId,
    editingTabId,
  ]);

  return (
    <div className="min-h-full bg-slate-50 dark:bg-slate-950 py-6 pb-16">
      <div className="max-w-[1600px] mx-auto px-4 sm:px-6 lg:px-8 space-y-6">
        {/* Barra superior compacta */}
        <div className="bg-white dark:bg-slate-900 rounded-2xl shadow-sm border border-gray-100 dark:border-slate-800 px-5 py-4">
          <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
            <div>
              <h1 className="text-lg sm:text-xl font-bold text-gray-900 dark:text-slate-50">
                Nueva venta
              </h1>
              <p className="text-xs text-gray-500 dark:text-slate-400 mt-1">
                F9 nueva pestaña · F10 buscar producto · F12 pagar
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <ActiveRegisterBadge />
              <QuickShiftAction />
              <button
                type="button"
                onClick={() => setIsPrinterModalOpen(true)}
                title="Configuración de comandera / ticket térmico de este equipo"
                className="px-2.5 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300 border border-slate-200/60 dark:border-slate-700/60 transition-colors shadow-2xs flex items-center gap-1.5 text-xs font-bold active:scale-95"
              >
                <FaPrint className="w-3 h-3 text-indigo-500" />
                <span className="hidden sm:inline">Comandera</span>
              </button>
              <span className="px-3 py-1 rounded-full text-xs font-semibold bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300">
                Líneas: {cart.length}
              </span>
              <span className="px-3 py-1 rounded-full text-xs font-semibold bg-blue-50 text-blue-700 dark:bg-blue-950/40 dark:text-blue-300">
                Total: {formatCurrency(total)}
              </span>
              <span className="px-3 py-1 rounded-full text-xs font-semibold bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-200">
                {selectedCustomer?.full_name || "Sin cliente"}
              </span>
            </div>
          </div>
        </div>
        {/* Pestañas de Ventas */}
        <div className="bg-white dark:bg-slate-900 rounded-2xl shadow-sm border border-gray-100 dark:border-slate-800 p-2">
          <SaleTabs
            tabs={tabs}
            activeTabId={activeTabId}
            editingTabId={editingTabId}
            editingTabName={editingTabName}
            onTabClick={setActiveTabId}
            onTabDoubleClick={startEditingTab}
            onNewTab={addNewTab}
            onCloseTab={closeTab}
            onSaveTabName={saveTabName}
            onCancelEditingTab={cancelEditingTab}
            setEditingTabName={setEditingTabName}
          />
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          {/* Columna Izquierda: Buscador y Lista de Productos (si se quisiera mostrar) */}
          <div className="lg:col-span-8 space-y-6">
            {/* Buscador de Productos */}
            <div className="bg-white dark:bg-slate-900 rounded-2xl shadow-sm border border-gray-100 dark:border-slate-800 overflow-visible">
              <div className="px-6 py-4 border-b border-blue-100 dark:border-blue-900/40 bg-gradient-to-r from-blue-50 to-white dark:from-blue-950/30 dark:to-slate-900">
                <h2 className="text-lg font-bold text-gray-800 dark:text-slate-100 flex items-center gap-2">
                  <FaShoppingCart className="text-blue-600" /> Agregar Productos
                </h2>
                <p className="text-sm text-gray-500 dark:text-slate-400 mt-1">
                  Busca por nombre, SKU o codigo de barras.
                </p>
              </div>
              <div className="p-6">
                <ProductSearch
                  onProductSelect={handleAddProduct}
                  isEditingTab={editingTabId !== null}
                  customerType={selectedCustomer?.customer_type}
                />
              </div>
            </div>

            {/* Lista del Carrito */}
            <CartList
              cart={cart}
              customerType={selectedCustomer?.customer_type}
              onUpdateQuantity={handleUpdateQuantity}
              onRemoveFromCart={handleRemoveFromCart}
              onUpdateCustomPrice={handleUpdateCustomPrice}
            />
          </div>

          {/* Columna Derecha: Cliente y Resumen */}
          <div className="lg:col-span-4 space-y-6">
            {/* Selección de Cliente */}
            <div className="bg-white dark:bg-slate-900 rounded-2xl shadow-sm border border-gray-100 dark:border-slate-800 overflow-hidden">
              <div className="px-6 py-4 border-b border-emerald-100 dark:border-emerald-900/40 bg-gradient-to-r from-emerald-50 to-white dark:from-emerald-950/30 dark:to-slate-900">
                <h2 className="text-lg font-bold text-gray-800 dark:text-slate-100 flex items-center gap-2">
                  <FaUser className="text-emerald-600" /> Cliente
                </h2>
                <p className="text-sm text-gray-500 dark:text-slate-400 mt-1">
                  Selecciona el cliente para esta venta.
                </p>
              </div>
              <div className="p-6">
                <div className="relative">
                  <FaSearch className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
                  <input
                    type="text"
                    value={customerQuery}
                    onChange={(e) => {
                      setCustomerQuery(e.target.value);
                      if (!isCustomerMenuOpen) setIsCustomerMenuOpen(true);
                    }}
                    onFocus={() => {
                      setIsCustomerMenuOpen(true);
                    }}
                    onBlur={() => {
                      setTimeout(() => setIsCustomerMenuOpen(false), 120);
                    }}
                    placeholder={selectedCustomer ? `Cliente: ${selectedCustomer.full_name}` : "Buscar cliente..."}
                    className="w-full pl-10 pr-3 py-3 border border-gray-300 dark:border-slate-600 rounded-xl focus:ring-2 focus:ring-emerald-500 focus:border-transparent bg-gray-50 dark:bg-slate-950 hover:bg-white dark:bg-slate-900 transition-colors"
                  />
                </div>
                {isCustomerMenuOpen && (
                  <div className="mt-3 max-h-64 overflow-y-auto rounded-xl border border-gray-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-lg">
                    {filteredCustomers.length === 0 ? (
                      <div className="px-4 py-3 text-sm text-gray-500 dark:text-slate-400">
                        No hay clientes con ese nombre
                      </div>
                    ) : (
                      filteredCustomers.map((customer) => (
                        <button
                          key={customer.id}
                          type="button"
                          onClick={() => {
                            setSelectedCustomer(customer);
                            setCustomerQuery("");
                            setIsCustomerMenuOpen(false);
                          }}
                          className={`w-full text-left px-4 py-2.5 text-sm transition-colors border-b border-gray-100 dark:border-slate-800 last:border-b-0 ${
                            selectedCustomer?.id === customer.id
                              ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300"
                              : "hover:bg-emerald-50/70 dark:hover:bg-emerald-950/30 text-gray-700 dark:text-slate-200"
                          }`}
                        >
                          {customer.full_name}
                        </button>
                      ))
                    )}
                  </div>
                )}
                {selectedCustomer && (
                  <div className="mt-4 p-4 bg-emerald-50/70 dark:bg-emerald-950/30 rounded-xl border border-emerald-100 dark:border-emerald-900/40 space-y-2">
                    <div className="flex items-center justify-between">
                      <p className="text-sm font-bold text-emerald-900 dark:text-emerald-50">
                        {selectedCustomer.full_name}
                      </p>
                      <span className="px-2 py-0.5 rounded-lg text-3xs font-extrabold uppercase bg-emerald-100 dark:bg-emerald-900/50 text-emerald-800 dark:text-emerald-300">
                        {selectedCustomer.customer_type}
                      </span>
                    </div>

                    {/* ESTADO EN CUENTA CORRIENTE */}
                    {selectedCustomer.full_name !== "Consumidor Final" && (
                      <div className="pt-2 border-t border-emerald-200/60 dark:border-emerald-900/50 space-y-1.5">
                        <div className="flex items-center justify-between">
                          <span className="text-3xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                            Saldo en Cta. Cte. (Fiado):
                          </span>
                          {customerDebtInfo.loading ? (
                            <span className="text-3xs text-slate-400 animate-pulse">Consultando...</span>
                          ) : customerDebtInfo.totalDebt > 0 ? (
                            <span className="text-xs font-black text-rose-600 dark:text-rose-400">
                              {formatCurrency(customerDebtInfo.totalDebt)}
                            </span>
                          ) : (
                            <span className="text-3xs font-bold text-emerald-600 dark:text-emerald-400">
                              Al día ($0,00)
                            </span>
                          )}
                        </div>

                        {customerDebtInfo.totalDebt > 0 && (
                          <div className="text-[10px] text-slate-500 dark:text-slate-400 flex justify-between items-center">
                            <span>
                              {customerDebtInfo.pendingCount} comp. ({formatCurrency(customerDebtInfo.salesDebt)} mostrador + {formatCurrency(customerDebtInfo.ordersDebt)} pedidos)
                            </span>
                            <Link
                              href={`/dashboard/clientes/${selectedCustomer.id}`}
                              target="_blank"
                              className="text-indigo-600 dark:text-indigo-400 hover:underline font-bold"
                            >
                              Ver ficha →
                            </Link>
                          </div>
                        )}

                        {paymentMethod === "cuenta_corriente" && total > 0 && (
                          <div className="mt-2 p-2.5 bg-amber-500/10 dark:bg-amber-500/20 rounded-lg border border-amber-500/30 text-xs">
                            <span className="text-[10px] font-bold text-amber-800 dark:text-amber-300 block uppercase tracking-wide">
                              Nuevo saldo tras esta venta:
                            </span>
                            <span className="text-sm font-black text-amber-700 dark:text-amber-400 block mt-0.5">
                              {formatCurrency(customerDebtInfo.totalDebt + total)}
                            </span>
                          </div>
                        )}
                      </div>
                    )}

                    {/* BENEFICIO DE REFERIDO */}
                    <div className="pt-2 border-t border-emerald-200/60 dark:border-emerald-900/50 space-y-2">
                      <ReferralBadge
                        customerId={selectedCustomer.id}
                        onDiscountAvailable={(d) => {
                          setReferralDiscount(d);
                          if (d) setApplyReferralDiscount(true);
                        }}
                      />
                      {referralDiscount && (
                        <label className="flex items-center gap-2 p-2 rounded-xl bg-white/70 dark:bg-slate-900/70 border border-emerald-200 dark:border-emerald-800/60 text-xs font-bold text-emerald-800 dark:text-emerald-200 cursor-pointer select-none">
                          <input
                            type="checkbox"
                            checked={applyReferralDiscount}
                            onChange={(e) => setApplyReferralDiscount(e.target.checked)}
                            className="w-4 h-4 rounded text-emerald-600 focus:ring-emerald-500"
                          />
                          <span>Aplicar {referralDiscount.discount_percent}% de descuento</span>
                        </label>
                      )}
                    </div>
                  </div>
                )}
              </div>
            </div>



            {/* Resumen de Venta */}
            <div className="bg-white dark:bg-slate-900 rounded-2xl shadow-lg border border-gray-100 dark:border-slate-800 sticky top-6 overflow-hidden">
              <div className="px-6 py-4 border-b border-emerald-100 dark:border-emerald-900/40 bg-gradient-to-r from-emerald-50 to-white dark:from-emerald-950/30 dark:to-slate-900">
                <h2 className="text-lg font-bold text-gray-800 dark:text-slate-100 flex items-center gap-2">
                  <FaMoneyBillWave className="text-emerald-600" /> Resumen
                </h2>
                <p className="text-sm text-gray-500 dark:text-slate-400 mt-1">
                  Total y acciones de cobro.
                </p>
              </div>

              <div className="p-6">
                <div className="space-y-4 mb-8">
                  <div className="flex justify-between items-center text-sm text-gray-600 dark:text-slate-300">
                    <span>Líneas</span>
                    <span>{cart.length}</span>
                  </div>

                  {referralDiscount && applyReferralDiscount && (
                    <div className="flex justify-between items-center text-xs font-semibold text-emerald-600 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-950/30 px-3 py-1.5 rounded-lg border border-emerald-200 dark:border-emerald-800/40">
                      <span>Descuento Referido ({referralDiscount.discount_percent}%)</span>
                      <span className="font-black">-{referralDiscount.discount_percent}%</span>
                    </div>
                  )}

                  <div className="border-t border-dashed border-gray-200 dark:border-slate-700 pt-4 flex justify-between items-center">
                    <span className="text-xl font-bold text-gray-900 dark:text-slate-50">Total</span>
                    <span className="text-3xl font-bold text-emerald-600">
                      {formatCurrency(total)}
                    </span>
                  </div>
                </div>

                <button
                  onClick={() => {
                    if (cart.length === 0) {
                      toast.error("El carrito está vacío");
                      return;
                    }
                    if (!selectedCustomer) {
                      toast.error("Selecciona un cliente");
                      return;
                    }
                    setShowPaymentPanel(true);
                  }}
                  className="w-full py-4 bg-gradient-to-r from-blue-600 to-indigo-600 text-white font-bold rounded-xl hover:from-blue-700 hover:to-indigo-700 transition-all shadow-lg hover:shadow-xl transform hover:-translate-y-0.5 active:translate-y-0 flex items-center justify-center gap-2 text-lg"
                >
                  <span>Pagar</span>
                  <span className="bg-white dark:bg-slate-900/20 px-2 py-0.5 rounded text-sm font-normal">
                    F12
                  </span>
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Modales */}
      <PaymentModal
        isOpen={showPaymentPanel}
        onClose={() => setShowPaymentPanel(false)}
        onConfirm={handleFinalizeSale}
        total={total}
        customerName={selectedCustomer?.full_name || "Cliente"}
        cartItemsCount={cart.length}
        paymentMethod={paymentMethod}
        setPaymentMethod={setPaymentMethod}
        amountPaid={amountPaid}
        setAmountPaid={setAmountPaid}
        useMixedPayment={useMixedPayment}
        setUseMixedPayment={setUseMixedPayment}
        paymentMethods={paymentMethods}
        setPaymentMethods={setPaymentMethodsState}
        handleAddPaymentMethod={handleAddPaymentMethod}
        handleRemovePaymentMethod={handleRemovePaymentMethod}
        handleUpdatePaymentMethod={handleUpdatePaymentMethod}
        getTotalPaidFromMixed={getTotalPaidFromMixed}
        loading={loading}
        payToSupplier={payToSupplier}
        setPayToSupplier={setPayToSupplier}
        selectedSupplierId={selectedSupplierId}
        setSelectedSupplierId={setSelectedSupplierId}
        suppliers={suppliers}
        customerPriorDebt={customerDebtInfo.totalDebt}
        referralDiscount={referralDiscount}
        onApplyReferralCode={handleApplyReferralCode}
      />

      <ProductSearchModal
        isOpen={showProductSearchModal}
        onClose={() => setShowProductSearchModal(false)}
        onSelectProduct={handleAddProduct}
        customerType={selectedCustomer?.customer_type}
      />

      {/* Modal de Ticket de Venta Rápido */}
      <SaleTicketModal
        isOpen={showTicketModal}
        onClose={() => setShowTicketModal(false)}
        saleId={completedSaleId}
      />

      {/* Modal de Configuración de Comandera / Impresora Térmica */}
      <TerminalPrinterModal
        isOpen={isPrinterModalOpen}
        onClose={() => setIsPrinterModalOpen(false)}
      />

      <ShortcutsBar />
    </div>
  );
}
