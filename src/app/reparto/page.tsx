"use client";

import { useState, useEffect, useCallback, useMemo } from "react";
import { supabase } from "@/lib/supabaseClient";
import toast from "react-hot-toast";
import { User } from "@supabase/supabase-js";
import { Database } from "@/lib/database.types";
import { useRouter } from "next/navigation";
import { useBranch } from "@/contexts/BranchContext";
import { cacheOfflineSnapshot, loadOfflineSnapshot, saveOfflineSnapshot, toOfflineJson } from "@/lib/offlineStorage";
import { isNetworkFailure, submitOfflineOperation } from "@/lib/offlineSync";

// Components
import DeliveryHeader from "./components/DeliveryHeader";
import NewOrderView from "./components/NewOrderView";
import DailyOrdersView from "./components/DailyOrdersView";
import HistoryView from "./components/HistoryView";
import DebtorsView from "./components/DebtorsView";

// Modals
import AddCustomerModal from "./components/modals/AddCustomerModal";
import AddProductModal from "./components/modals/AddProductModal";
import DeliveryConfirmationModal from "./components/modals/DeliveryConfirmationModal";
import RemitoModal from "./components/modals/RemitoModal";
import CancelOrderModal from "./components/modals/CancelOrderModal";
import NotDeliveredModal from "./components/modals/NotDeliveredModal";
import RescheduleDeliveryModal from "./components/modals/RescheduleDeliveryModal";
import OrderDetailsModal from "./components/modals/OrderDetailsModal";
import EditOrderModal from "./components/modals/EditOrderModal";

// --- Tipos de Datos ---
type Customer = Database["public"]["Tables"]["customers"]["Row"] & {
  reference?: string | null;
};
type Product = Database["public"]["Tables"]["products"]["Row"];
type CartItem = Product & { quantity: number };
type Order = {
  id: string;
  customer_id: string;
  total_amount: number;
  amount_paid: number;
  amount_pending: number;
  payment_method: string | null;
  delivery_failure_reason?: string | null;
  delivery_failure_notes?: string | null;
  scheduled_delivery_date?: string | null;
  status: string;
  offlinePending?: boolean;
  created_at: string;
  profile_id: string;
  customers: {
    full_name: string;
    address?: string | null;
    reference?: string | null;
  };
};

const DAILY_PAGE_SIZE = 10;
const HISTORY_PAGE_SIZE = 10;

export default function RepartoPage() {
  const { activeBranch } = useBranch();
  const [view, setView] = useState("new_order");
  const [isOnline, setIsOnline] = useState(true);
  const [dailyOrders, setDailyOrders] = useState<Order[]>([]);
  const [allOrders, setAllOrders] = useState<Order[]>([]);
  const router = useRouter();
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [selectedCustomer, setSelectedCustomer] = useState<Customer | null>(
    null
  );
  const [cart, setCart] = useState<CartItem[]>([]);
  const [currentUser, setCurrentUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(false);

  // Modal States
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [isDeliveryModalOpen, setIsDeliveryModalOpen] = useState(false);
  const [isRemitoModalOpen, setIsRemitoModalOpen] = useState(false);
  const [isEditOrderModalOpen, setIsEditOrderModalOpen] = useState(false);
  const [isAddCustomerModalOpen, setIsAddCustomerModalOpen] = useState(false);
  const [isCancelOrderModalOpen, setIsCancelOrderModalOpen] = useState(false);
  const [isNotDeliveredModalOpen, setIsNotDeliveredModalOpen] = useState(false);
  const [isRescheduleModalOpen, setIsRescheduleModalOpen] = useState(false);
  const [isOrderDetailsModalOpen, setIsOrderDetailsModalOpen] = useState(false);

  // Selection States
  const [selectedOrderForDelivery, setSelectedOrderForDelivery] =
    useState<Order | null>(null);
  const [selectedOrderForCancel, setSelectedOrderForCancel] =
    useState<Order | null>(null);
  const [selectedOrderForNotDelivered, setSelectedOrderForNotDelivered] =
    useState<Order | null>(null);
  const [selectedOrderForReschedule, setSelectedOrderForReschedule] =
    useState<Order | null>(null);
  const [selectedOrderIdForRemito, setSelectedOrderIdForRemito] = useState<
    string | null
  >(null);
  const [selectedOrderIdForEdit, setSelectedOrderIdForEdit] = useState<
    string | null
  >(null);
  const [selectedOrderIdForDetails, setSelectedOrderIdForDetails] = useState<
    string | null
  >(null);

  const [discount, setDiscount] = useState(0);
  const [shipping, setShipping] = useState(0);
  const [historyFilter, setHistoryFilter] = useState("all");
  const [dailyPage, setDailyPage] = useState(1);
  const [historyPage, setHistoryPage] = useState(1);
  const [dailyTotalCount, setDailyTotalCount] = useState(0);
  const [historyTotalCount, setHistoryTotalCount] = useState(0);
  const [pendingTotalCount, setPendingTotalCount] = useState(0);
  const [deliveredTotalCount, setDeliveredTotalCount] = useState(0);

  // Date State for Daily View — usar zona horaria Argentina para evitar desfasaje con UTC
  const [selectedDate, setSelectedDate] = useState(() => {
    const now = new Date();
    // toLocaleDateString con timeZone Argentina siempre devuelve la fecha local correcta
    return now.toLocaleDateString("en-CA", { timeZone: "America/Argentina/Buenos_Aires" }); // Formato YYYY-MM-DD
  });

  // Fetch customers
  const fetchCustomers = useCallback(async () => {
    try {
      const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
      if (sessionError) throw sessionError;
      const userId = sessionData.session?.user.id;
      if (!userId) return;

      if (!navigator.onLine) {
        const cachedCustomers = await loadOfflineSnapshot<Customer[]>(userId, "customers");
        if (!cachedCustomers) {
          throw new Error("No hay clientes preparados en este dispositivo. Conectate para actualizar los datos offline.");
        }
        setCustomers(cachedCustomers);
        setSelectedCustomer((current) => current ?? cachedCustomers[0] ?? null);
        return;
      }

      const { data, error } = await supabase
        .from("customers")
        .select("*")
        .eq("is_active", true)
        .order("full_name");

      if (error) throw error;

      if (data) {
        setCustomers(data);
        await cacheOfflineSnapshot(userId, "customers", data);
        if (data.length > 0 && !selectedCustomer) {
          setSelectedCustomer(data[0]);
        }
      }
    } catch (error) {
      if (isNetworkFailure(error)) {
        try {
          const { data: sessionData } = await supabase.auth.getSession();
          const userId = sessionData.session?.user.id;
          const cachedCustomers = userId
            ? await loadOfflineSnapshot<Customer[]>(userId, "customers")
            : null;
          if (cachedCustomers) {
            setCustomers(cachedCustomers);
            setSelectedCustomer((current) => current ?? cachedCustomers[0] ?? null);
            return;
          }
        } catch (cacheError) {
          console.error("[Reparto] No se pudo recuperar la copia local de clientes:", cacheError);
        }
      }
      console.error("[Reparto] No se pudieron cargar los clientes:", error);
      toast.error(error instanceof Error ? error.message : "Error al cargar clientes");
    }
  }, [selectedCustomer]);

  // Fetch daily orders
  const fetchDailyHistory = useCallback(
    async (_userId: string, date: string, page: number) => {
      try {
        const dailySelectFields =
          "id, total_amount, status, created_at, scheduled_delivery_date, customer_id, profile_id, amount_paid, amount_pending, payment_method, delivery_failure_reason, delivery_failure_notes, customers(full_name, address, reference)";
        const [year, month, day] = date.split("-").map(Number);
        const nextDay = new Date(Date.UTC(year, month - 1, day + 1)).toISOString().slice(0, 10);
        const from = (page - 1) * DAILY_PAGE_SIZE;
        const to = from + DAILY_PAGE_SIZE - 1;
        if (!activeBranch) return;
        const snapshotKey = `deliveryOrders:${activeBranch.id}:${date}`;
        let allOrdersForDate: Order[];

        if (!navigator.onLine) {
          const cachedOrders = await loadOfflineSnapshot<Order[]>(_userId, snapshotKey);
          if (!cachedOrders) {
            throw new Error("No hay una planilla offline preparada para esta fecha. Conectate y esperá la preparación automática.");
          }
          allOrdersForDate = cachedOrders;
        } else {
          const loadedOrders: Order[] = [];
          for (let offset = 0; ; offset += 1000) {
            const { data, error } = await (supabase as any)
              .from("orders")
              .select(dailySelectFields)
              .gte("scheduled_delivery_date", date)
              .lt("scheduled_delivery_date", nextDay)
              .eq("branch_id", activeBranch.id)
              .order("created_at", { ascending: false })
              .range(offset, offset + 999);
            if (error) throw error;
            loadedOrders.push(...((data ?? []) as unknown as Order[]));
            if (!data || data.length < 1000) break;
          }
          allOrdersForDate = loadedOrders;
          await cacheOfflineSnapshot(_userId, snapshotKey, allOrdersForDate);
        }

        setDailyOrders(allOrdersForDate.slice(from, to + 1));
        setDailyTotalCount(allOrdersForDate.length);
        setPendingTotalCount(allOrdersForDate.filter((order) => order.status === "pendiente").length);
        setDeliveredTotalCount(allOrdersForDate.filter((order) => order.status === "entregado").length);
      } catch (error: any) {
        console.error("[Reparto] No se pudo cargar la planilla:", error);
        toast.error(error instanceof Error ? error.message : "No se pudo cargar la planilla.");
      }
    },
    [activeBranch]
  );

  // Fetch all orders history
  const fetchAllOrdersHistory = useCallback(async (_userId: string, page: number, filter: string) => {
    if (!navigator.onLine) return;
    try {
      const from = (page - 1) * HISTORY_PAGE_SIZE;
      const to = from + HISTORY_PAGE_SIZE - 1;

      let query = (supabase as any)
        .from("orders")
        .select(
          "id, total_amount, status, created_at, scheduled_delivery_date, customer_id, profile_id, amount_paid, amount_pending, payment_method, delivery_failure_reason, delivery_failure_notes, customers(full_name, address, reference)",
          { count: "exact" }
        )
        .order("created_at", { ascending: false });

      query = query.eq("branch_id", activeBranch?.id);
      if (filter !== "all") {
        query = query.eq("status", filter);
      }

      const { data, error, count } = await query.range(from, to);

      if (error) throw error;
      setAllOrders((data || []) as unknown as Order[]);
      setHistoryTotalCount(count || 0);
    } catch (error: any) {
      toast.error("No se pudo cargar el historial completo.");
    }
  }, [activeBranch]);

  // Load initial data
  useEffect(() => {
    async function loadInitialData() {
      const {
        data: { session },
      } = await supabase.auth.getSession();
      if (session?.user) {
        setCurrentUser(session.user);
      } else {
        router.push("/login");
      }
      fetchCustomers();
    }
    loadInitialData();
  }, [
    fetchAllOrdersHistory,
    fetchCustomers,
    router,
  ]);

  useEffect(() => {
    const handleOnline = () => {
      setIsOnline(true);
      if (currentUser && activeBranch) {
        fetchDailyHistory(currentUser.id, selectedDate, dailyPage);
        fetchAllOrdersHistory(currentUser.id, historyPage, historyFilter);
      }
    };
    const handleOffline = () => {
      setIsOnline(false);
    };
    setIsOnline(navigator.onLine);
    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
    };
  }, [activeBranch, currentUser, dailyPage, fetchAllOrdersHistory, fetchDailyHistory, historyFilter, historyPage, selectedDate]);

  useEffect(() => {
    if (!currentUser || !activeBranch) return;
    fetchDailyHistory(currentUser.id, selectedDate, dailyPage);
  }, [activeBranch, currentUser, selectedDate, dailyPage, fetchDailyHistory]);

  useEffect(() => {
    if (!currentUser || !activeBranch) return;
    fetchAllOrdersHistory(currentUser.id, historyPage, historyFilter);
  }, [activeBranch, currentUser, historyPage, historyFilter, fetchAllOrdersHistory]);

  useEffect(() => {
    setDailyPage(1);
  }, [selectedDate]);

  useEffect(() => {
    setHistoryPage(1);
  }, [historyFilter]);

  // Real-time subscription for orders
  useEffect(() => {
    if (!currentUser) return;

    const ordersChannel = supabase
      .channel("realtime-orders")
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "orders",
          // Sin filtro de profile_id: escucha cambios en todos los pedidos del negocio
        },
        (payload) => {
          console.log("Order change detected:", payload);
          fetchDailyHistory(currentUser.id, selectedDate, dailyPage);
          fetchAllOrdersHistory(currentUser.id, historyPage, historyFilter);
        }
      )
      .subscribe();

    return () => {
      ordersChannel.unsubscribe();
    };
  }, [currentUser, fetchDailyHistory, fetchAllOrdersHistory, selectedDate]);

  useEffect(() => {
    const refreshAfterSync = () => {
      if (!currentUser || !activeBranch || !navigator.onLine) return;
      fetchDailyHistory(currentUser.id, selectedDate, dailyPage);
      fetchAllOrdersHistory(currentUser.id, historyPage, historyFilter);
    };
    window.addEventListener("frontstock:offline-synced", refreshAfterSync);
    return () => window.removeEventListener("frontstock:offline-synced", refreshAfterSync);
  }, [activeBranch, currentUser, dailyPage, fetchAllOrdersHistory, fetchDailyHistory, historyFilter, historyPage, selectedDate]);

  // Calculate subtotal and total
  const subTotal = useMemo(() => {
    if (!selectedCustomer) return 0;
    return cart.reduce((acc, item) => {
      const price =
        selectedCustomer.customer_type === "mayorista"
          ? item.price_mayorista
          : item.price_minorista;
      const numericPrice = parseFloat(String(price)) || 0;
      const quantity = parseInt(String(item.quantity)) || 0;
      return acc + numericPrice * quantity;
    }, 0);
  }, [cart, selectedCustomer]);

  const total = useMemo(() => {
    const numericSubTotal = parseFloat(String(subTotal)) || 0;
    const numericDiscount = parseFloat(String(discount)) || 0;
    const numericShipping = parseFloat(String(shipping)) || 0;
    return (
      numericSubTotal -
      numericSubTotal * (numericDiscount / 100) +
      numericShipping
    );
  }, [subTotal, discount, shipping]);

  // Handle add product to cart
  const handleAddProduct = useCallback(
    (productToAdd: Product) => {
      if (!selectedCustomer) {
        toast.error("Por favor, selecciona un cliente.");
        return;
      }

      const existingItem = cart.find((item) => item.id === productToAdd.id);

      if (existingItem) {
        if (existingItem.quantity < (productToAdd.stock || 0)) {
          setCart(
            cart.map((item) =>
              item.id === productToAdd.id
                ? { ...item, quantity: item.quantity + 1 }
                : item
            )
          );
          toast.success("Cantidad actualizada");
        } else {
          toast.error("No hay más stock disponible.");
        }
      } else {
        if ((productToAdd.stock || 0) > 0) {
          setCart([...cart, { ...productToAdd, quantity: 1 }]);
          toast.success("Producto agregado");
        } else {
          toast.error("Este producto no tiene stock.");
        }
      }
    },
    [cart, selectedCustomer]
  );

  // Handle update quantity
  const handleUpdateQuantity = useCallback(
    (productId: string, newQuantity: number) => {
      if (newQuantity <= 0) {
        setCart(cart.filter((item) => item.id !== productId));
        toast.success("Producto eliminado");
      } else {
        const product = cart.find((item) => item.id === productId);
        if (product && newQuantity > (product.stock || 0)) {
          toast.error("No hay más stock disponible.");
          return;
        }
        setCart(
          cart.map((item) =>
            item.id === productId ? { ...item, quantity: newQuantity } : item
          )
        );
      }
    },
    [cart]
  );

  const handleFinalizeOrder = async () => {
    if (!activeBranch) {
      toast.error("Selecciona una sucursal activa antes de crear el pedido");
      return;
    }

    if (!selectedCustomer || cart.length === 0 || !currentUser?.id) {
      toast.error("Faltan datos para completar el pedido.");
      return;
    }

    if (total <= 0) {
      toast.error("El total debe ser mayor a 0.");
      return;
    }

    setLoading(true);
    const loadingToast = toast.loading(
      navigator.onLine ? "Guardando pedido..." : "Guardando pedido en este dispositivo..."
    );

    try {
      const now = new Date();
      const timePart = now.toTimeString().split(" ")[0]; // "HH:MM:SS"
      const createdDateString = `${selectedDate}T${timePart}-03:00`;
      const orderId = crypto.randomUUID();
      const orderPayload = {
        order_id: orderId,
        customer_id: selectedCustomer.id,
        profile_id: currentUser.id,
        branch_id: activeBranch.id,
        total_amount: total,
        status: "pendiente",
        payment_method: null,
        amount_paid: 0,
        amount_pending: total,
        scheduled_delivery_date: selectedDate,
        created_at: createdDateString,
        items: cart.map((item) => ({
          product_id: item.id,
          quantity: item.quantity,
          price:
            selectedCustomer.customer_type === "mayorista"
              ? item.price_mayorista
              : item.price_minorista,
          promotion: { applied: false },
        })),
      };
      const snapshotKey = `deliveryOrders:${activeBranch.id}:${selectedDate}`;
      const cachedOrders = !navigator.onLine
        ? await loadOfflineSnapshot<Order[]>(currentUser.id, snapshotKey)
        : null;
      if (!navigator.onLine && !cachedOrders) {
        throw new Error("No hay una planilla offline preparada para esta fecha. Conectate y esperá la preparación automática.");
      }
      const submission = await submitOfflineOperation({
        id: crypto.randomUUID(),
        userId: currentUser.id,
        branchId: activeBranch.id,
        type: "order",
        payload: toOfflineJson(orderPayload),
      });

      if (submission.queued) {
        const pendingOrder: Order = {
          id: orderId,
          customer_id: selectedCustomer.id,
          total_amount: total,
          amount_paid: 0,
          amount_pending: total,
          payment_method: null,
          scheduled_delivery_date: selectedDate,
          status: "pendiente",
          offlinePending: true,
          created_at: createdDateString,
          profile_id: currentUser.id,
          customers: {
            full_name: selectedCustomer.full_name,
            address: selectedCustomer.address,
            reference: selectedCustomer.reference,
          },
        };
        let snapshotSaveFailed = false;
        if (cachedOrders) {
          try {
            await saveOfflineSnapshot(currentUser.id, snapshotKey, [
              pendingOrder,
              ...cachedOrders,
            ]);
          } catch (error) {
            snapshotSaveFailed = true;
            console.error("[Reparto] El pedido quedó en cola, pero no se pudo actualizar la planilla local:", error);
          }
        }
        setDailyOrders((previous) => [
          pendingOrder,
          ...previous.filter((order) => order.id !== orderId),
        ].slice(0, DAILY_PAGE_SIZE));
        setDailyTotalCount((count) => count + 1);
        setPendingTotalCount((count) => count + 1);
        toast.success(
          "Pedido guardado en este dispositivo; se validará y sincronizará al recuperar la conexión.",
          { id: loadingToast }
        );
        if (snapshotSaveFailed) {
          toast.error("El pedido está en la cola, pero no se pudo actualizar la planilla local. No cierres esta sesión hasta sincronizar.");
        }
      } else {
        toast.success("¡Pedido registrado exitosamente!", { id: loadingToast });
        fetchDailyHistory(currentUser.id, selectedDate, dailyPage);
        fetchAllOrdersHistory(currentUser.id, historyPage, historyFilter);
      }

      // Limpiar formulario
      setCart([]);
      if (customers.length > 0) setSelectedCustomer(customers[0]);
      setDiscount(0);
      setView("daily"); // Switch to daily view after order
    } catch (error) {
      console.error("Error creating order:", error);
      const errorMessage = error instanceof Error ? error.message : "Error al registrar el pedido";
      const insufficientStockMatch = errorMessage.match(
        /Stock insuficiente para el producto ([0-9a-f-]{36})/i
      );
      const insufficientProductId = insufficientStockMatch?.[1];
      const insufficientProduct = insufficientProductId
        ? cart.find((item) => item.id === insufficientProductId)
        : null;

      if (insufficientProduct && activeBranch) {
        try {
          const { data: branchStock, error: stockError } = await (supabase as any)
            .from("branch_stock")
            .select("stock")
            .eq("branch_id", activeBranch.id)
            .eq("product_id", insufficientProduct.id)
            .maybeSingle();
          if (stockError) throw stockError;

          const currentStock = Number(branchStock?.stock ?? 0);
          setCart((items) =>
            items.map((item) =>
              item.id === insufficientProduct.id ? { ...item, stock: currentStock } : item
            )
          );
          toast.error(
            `No se registró el pedido de "${insufficientProduct.name}". ${errorMessage}. Stock actual en esta pantalla: ${currentStock}; cantidad en el pedido: ${insufficientProduct.quantity}.`,
            { id: loadingToast, duration: 7000 }
          );
        } catch (stockError) {
          console.error("[Reparto] No se pudo actualizar el stock de la sucursal:", stockError);
          toast.error(
            `No se registró el pedido porque el stock de "${insufficientProduct.name}" cambió. Actualiza la cantidad e intenta nuevamente.`,
            { id: loadingToast, duration: 7000 }
          );
        }
      } else {
        toast.error(errorMessage, { id: loadingToast });
      }
    } finally {
      setLoading(false);
    }
  };

  const updateLocalDelivery = async (
    orderId: string,
    changes: Partial<Order>,
    debtAllocation?: { itemId: string; amount: number }
  ) => {
    if (!currentUser || !activeBranch) return;
    const snapshotKey = `deliveryOrders:${activeBranch.id}:${selectedDate}`;
    setDailyOrders((previous) =>
      previous.map((order) => order.id === orderId ? { ...order, ...changes } : order)
    );
    setAllOrders((previous) =>
      previous.map((order) => order.id === orderId ? { ...order, ...changes } : order)
    );
    try {
      const cachedOrders = await loadOfflineSnapshot<Order[]>(currentUser.id, snapshotKey);
      if (cachedOrders) {
        const updatedOrders = cachedOrders.map((order) =>
          order.id === orderId ? { ...order, ...changes } : order
        );
        await cacheOfflineSnapshot(
          currentUser.id,
          snapshotKey,
          updatedOrders
        );
        setDailyTotalCount(updatedOrders.length);
        setPendingTotalCount(updatedOrders.filter((order) => order.status === "pendiente").length);
        setDeliveredTotalCount(updatedOrders.filter((order) => order.status === "entregado").length);
      }
      if (debtAllocation) {
        const debtKey = `deliveryDebtOrders:${activeBranch.id}`;
        const debtOrders = await loadOfflineSnapshot<
          Array<{ id: string; customer_id: string; created_at: string; amount_pending: number }>
        >(currentUser.id, debtKey);
        if (debtOrders) {
          await cacheOfflineSnapshot(
            currentUser.id,
            debtKey,
            debtOrders
              .map((debt) => debt.id === debtAllocation.itemId
                ? { ...debt, amount_pending: Math.max(0, debt.amount_pending - debtAllocation.amount) }
                : debt)
              .filter((debt) => debt.amount_pending > 0)
          );
        }
      }
    } catch (error) {
      console.error("[Reparto] No se pudo actualizar la copia local de la planilla:", error);
    }
  };

  // Handle confirm delivery
  const handleConfirmDelivery = async (
    orderId: string,
    amountPaid: number,
    paymentMethod: string,
    paymentBreakdown?: {
      cash: number;
      transfer: number;
    },
    debtAllocation?: { itemId: string; itemType: "order" }
  ): Promise<boolean> => {
    // Buscar el pedido en ambas listas (diarios y historial)
    const order =
      dailyOrders.find((o) => o.id === orderId) ||
      allOrders.find((o) => o.id === orderId);
    if (!order) {
      toast.error("No se encontró el pedido");
      return false;
    }

    try {
      if (!activeBranch || !currentUser) {
        toast.error("Selecciona una sucursal activa.");
        return false;
      }

      const result = await submitOfflineOperation({
        id: crypto.randomUUID(),
        userId: currentUser.id,
        branchId: activeBranch.id,
        type: "delivery_confirm",
        payload: toOfflineJson({
          order_id: orderId,
          branch_id: activeBranch.id,
          amount_paid: amountPaid,
          payment_method: paymentMethod,
          cash: paymentBreakdown?.cash ?? 0,
          transfer: paymentBreakdown?.transfer ?? 0,
          debt_item_id: debtAllocation?.itemId ?? null,
          debt_item_type: debtAllocation?.itemType ?? null,
        }),
      });

      if (result.queued) {
        await updateLocalDelivery(orderId, {
          status: "entregado",
          offlinePending: true,
          amount_paid: debtAllocation ? order.amount_paid : order.amount_paid + amountPaid,
          amount_pending: debtAllocation ? order.amount_pending : Math.max(0, order.amount_pending - amountPaid),
          payment_method: paymentMethod,
        }, debtAllocation ? { itemId: debtAllocation.itemId, amount: amountPaid } : undefined);
        toast("Entrega y cobro guardados en este dispositivo; pendientes de sincronización.", { icon: "📴" });
      } else {
        toast.success("✅ Pedido marcado como entregado.");
        fetchDailyHistory(currentUser.id, selectedDate, dailyPage);
        fetchAllOrdersHistory(currentUser.id, historyPage, historyFilter);
      }
      return true;
    } catch (error: any) {
      toast.error(error instanceof Error ? error.message : "Error al marcar el pedido como entregado");
      console.error(error);
      return false;
    }
  };

  // Handle cancel order
  const handleCancelOrder = async (orderId: string) => {
    try {
      // 1. Usar RPC para cancelar y manejar stock automáticamente
      const { error } = await supabase.rpc("handle_order_status_change", {
        order_id_param: orderId,
        new_status_param: "cancelado",
      });

      if (error) throw error;

      toast.success("🚫 Pedido cancelado exitosamente. Stock devuelto.");

      // Refrescar datos
      if (currentUser) {
        fetchDailyHistory(currentUser.id, selectedDate, dailyPage);
        fetchAllOrdersHistory(currentUser.id, historyPage, historyFilter);
      }
    } catch (error: any) {
      toast.error("Error al cancelar el pedido");
      console.error(error);
    }
  };

  const handleNotDelivered = async (
    orderId: string,
    reason: string,
    notes: string
  ): Promise<boolean> => {
    try {
      if (!activeBranch || !currentUser) throw new Error("No hay sesión o sucursal activa.");
      const result = await submitOfflineOperation({
        id: crypto.randomUUID(),
        userId: currentUser.id,
        branchId: activeBranch.id,
        type: "delivery_failed",
        payload: toOfflineJson({
          order_id: orderId,
          branch_id: activeBranch.id,
          reason,
          notes,
        }),
      });

      if (result.queued) {
        await updateLocalDelivery(orderId, {
          status: "no_entregado",
          delivery_failure_reason: reason,
          delivery_failure_notes: notes || null,
          offlinePending: true,
        });
        toast("Entrega fallida guardada en este dispositivo; pendiente de sincronización.", { icon: "📴" });
      } else {
        toast.success("Se registró la entrega como no realizada.");
        fetchDailyHistory(currentUser.id, selectedDate, dailyPage);
        fetchAllOrdersHistory(currentUser.id, historyPage, historyFilter);
      }
      return true;
    } catch (error: any) {
      toast.error(error.message || "No se pudo registrar la entrega fallida");
      console.error(error);
      return false;
    }
  };

  const handleReschedule = async (
    orderId: string,
    date: string
  ): Promise<boolean> => {
    try {
      const { error } = await (supabase as any)
        .from("orders")
        .update({
          status: "pendiente",
          scheduled_delivery_date: date,
          delivery_failure_reason: null,
          delivery_failure_notes: null,
        })
        .eq("id", orderId)
        .eq("status", "no_entregado");
      if (error) throw error;

      toast.success("Entrega reprogramada correctamente.");
      if (currentUser) {
        fetchDailyHistory(currentUser.id, selectedDate, dailyPage);
        fetchAllOrdersHistory(currentUser.id, historyPage, historyFilter);
      }
      return true;
    } catch (error: any) {
      toast.error(error.message || "No se pudo reprogramar la entrega");
      console.error(error);
      return false;
    }
  };

  // Handle customer added
  const handleCustomerAdded = (newCustomer: Customer) => {
    setCustomers((prev) =>
      [...prev, newCustomer].sort((a, b) =>
        a.full_name.localeCompare(b.full_name)
      )
    );
    setSelectedCustomer(newCustomer);
    toast.success(`Cliente ${newCustomer.full_name} seleccionado`);
  };

  const handleLogout = async () => {
    await supabase.auth.signOut();
    router.push("/login");
  };

  const pendingOrdersCount = pendingTotalCount;
  const deliveredOrdersCount = deliveredTotalCount;

  const filteredHistoryOrders = useMemo(() => allOrders, [allOrders]);

  return (
    <div className="bg-slate-100 dark:bg-slate-950 min-h-screen font-sans">
      <AddProductModal
        isOpen={isModalOpen}
        onClose={() => setIsModalOpen(false)}
        onProductAdd={handleAddProduct}
      />
      <DeliveryConfirmationModal
        isOpen={isDeliveryModalOpen}
        order={selectedOrderForDelivery}
        onClose={() => setIsDeliveryModalOpen(false)}
        onConfirm={handleConfirmDelivery}
        userId={currentUser?.id ?? null}
        branchId={activeBranch?.id ?? null}
      />
      <RemitoModal
        isOpen={isRemitoModalOpen}
        onClose={() => setIsRemitoModalOpen(false)}
        orderId={selectedOrderIdForRemito}
      />
      <EditOrderModal
        isOpen={isEditOrderModalOpen}
        onClose={() => setIsEditOrderModalOpen(false)}
        orderId={selectedOrderIdForEdit}
        onOrderUpdated={() => {
          if (currentUser) {
            fetchDailyHistory(currentUser.id, selectedDate, dailyPage);
            fetchAllOrdersHistory(currentUser.id, historyPage, historyFilter);
          }
        }}
      />
      <AddCustomerModal
        isOpen={isAddCustomerModalOpen}
        onClose={() => setIsAddCustomerModalOpen(false)}
        onCustomerAdded={handleCustomerAdded}
      />
      <CancelOrderModal
        isOpen={isCancelOrderModalOpen}
        order={selectedOrderForCancel}
        onClose={() => setIsCancelOrderModalOpen(false)}
        onConfirm={handleCancelOrder}
      />
      <NotDeliveredModal
        isOpen={isNotDeliveredModalOpen}
        order={selectedOrderForNotDelivered}
        onClose={() => setIsNotDeliveredModalOpen(false)}
        onConfirm={handleNotDelivered}
      />
      <RescheduleDeliveryModal
        isOpen={isRescheduleModalOpen}
        order={selectedOrderForReschedule}
        onClose={() => setIsRescheduleModalOpen(false)}
        onConfirm={handleReschedule}
      />
      <OrderDetailsModal
        isOpen={isOrderDetailsModalOpen}
        onClose={() => setIsOrderDetailsModalOpen(false)}
        orderId={selectedOrderIdForDetails}
      />

      <DeliveryHeader
        currentUser={currentUser}
        pendingOrdersCount={pendingOrdersCount}
        isOnline={isOnline}
        view={view}
        setView={setView}
        onLogout={handleLogout}
      />

      {view === "new_order" && (
        <>
          <NewOrderView
            customers={customers}
            selectedCustomer={selectedCustomer}
            setSelectedCustomer={setSelectedCustomer}
            cart={cart}
            onAddProductClick={() => setIsModalOpen(true)}
            onAddCustomerClick={() => setIsAddCustomerModalOpen(true)}
            onUpdateQuantity={handleUpdateQuantity}
            subTotal={subTotal}
            discount={discount}
            setDiscount={setDiscount}
            shipping={shipping}
            setShipping={setShipping}
            total={total}
            onFinalizeOrder={handleFinalizeOrder}
            loading={loading}
            isOnline={isOnline}
          />
        </>
      )}

      {view === "daily" && (
        <DailyOrdersView
          isOnline={isOnline}
          dailyOrders={dailyOrders}
          pendingOrdersCount={pendingOrdersCount}
          deliveredOrdersCount={deliveredOrdersCount}
          selectedDate={selectedDate}
          onDateChange={setSelectedDate}
          currentPage={dailyPage}
          totalPages={Math.max(1, Math.ceil(dailyTotalCount / DAILY_PAGE_SIZE))}
          totalCount={dailyTotalCount}
          onPrevPage={() => setDailyPage((prev) => Math.max(1, prev - 1))}
          onNextPage={() =>
            setDailyPage((prev) =>
              Math.min(
                Math.max(1, Math.ceil(dailyTotalCount / DAILY_PAGE_SIZE)),
                prev + 1
              )
            )
          }
          onViewDetails={(id) => {
            setSelectedOrderIdForDetails(id);
            setIsOrderDetailsModalOpen(true);
          }}
          onEditOrder={(id) => {
            setSelectedOrderIdForEdit(id);
            setIsEditOrderModalOpen(true);
          }}
          onPrintRemito={(id) => {
            setSelectedOrderIdForRemito(id);
            setIsRemitoModalOpen(true);
          }}
          onDeliverOrder={(order) => {
            setSelectedOrderForDelivery(order);
            setIsDeliveryModalOpen(true);
          }}
          onCancelOrder={(order) => {
            setSelectedOrderForCancel(order);
            setIsCancelOrderModalOpen(true);
          }}
          onNotDeliveredOrder={(order) => {
            setSelectedOrderForNotDelivered(order);
            setIsNotDeliveredModalOpen(true);
          }}
          onRescheduleOrder={(order) => {
            setSelectedOrderForReschedule(order);
            setIsRescheduleModalOpen(true);
          }}
        />
      )}

      {view === "history" && (
        <HistoryView
          filteredHistoryOrders={filteredHistoryOrders}
          historyFilter={historyFilter}
          setHistoryFilter={setHistoryFilter}
          currentPage={historyPage}
          totalPages={Math.max(1, Math.ceil(historyTotalCount / HISTORY_PAGE_SIZE))}
          totalCount={historyTotalCount}
          onPrevPage={() => setHistoryPage((prev) => Math.max(1, prev - 1))}
          onNextPage={() =>
            setHistoryPage((prev) =>
              Math.min(
                Math.max(1, Math.ceil(historyTotalCount / HISTORY_PAGE_SIZE)),
                prev + 1
              )
            )
          }
          onViewDetails={(id) => {
            setSelectedOrderIdForDetails(id);
            setIsOrderDetailsModalOpen(true);
          }}
          onEditOrder={(id) => {
            setSelectedOrderIdForEdit(id);
            setIsEditOrderModalOpen(true);
          }}
          onPrintRemito={(id) => {
            setSelectedOrderIdForRemito(id);
            setIsRemitoModalOpen(true);
          }}
          onDeliverOrder={(order) => {
            setSelectedOrderForDelivery(order);
            setIsDeliveryModalOpen(true);
          }}
          onCancelOrder={(order) => {
            setSelectedOrderForCancel(order);
            setIsCancelOrderModalOpen(true);
          }}
          onNotDeliveredOrder={(order) => {
            setSelectedOrderForNotDelivered(order);
            setIsNotDeliveredModalOpen(true);
          }}
          onRescheduleOrder={(order) => {
            setSelectedOrderForReschedule(order);
            setIsRescheduleModalOpen(true);
          }}
        />
      )}

      {view === "debtors" && (
        <DebtorsView
          onPrintRemito={(id) => {
            setSelectedOrderIdForRemito(id);
            setIsRemitoModalOpen(true);
          }}
        />
      )}
    </div>
  );
}
