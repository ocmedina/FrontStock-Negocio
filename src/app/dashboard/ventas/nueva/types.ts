import { Database } from "@/lib/database.types";

export type Customer = Database["public"]["Tables"]["customers"]["Row"] & {
  debt?: number | null;
};
export type Product = Database["public"]["Tables"]["products"]["Row"];
export type CartItem = Product & { 
  quantity: number; 
  cartLineId?: string;
  salePresentation?: "bag" | "bulk";
  bulkWeightGrams?: number;
  loose_stock_grams?: number;
  customPrice?: number;
  taxRateId?: number;
  taxRateVal?: number;
};

export type ReferralDiscount = {
  id: string;
  referral_code: string;
  discount_percent: number;
  role: "referrer" | "referred";
  referrer_name?: string;
  referred_name?: string;
};

export type SaleTab = {
  id: number;
  name: string;
  selectedCustomer: Customer | null;
  cart: CartItem[];
  total: number;
  amountPaid: string;
  paymentMethod: string;
  useMixedPayment: boolean;
  paymentMethods: Array<{ method: string; amount: string }>;
  showPaymentPanel: boolean;
  payToSupplier: boolean;
  selectedSupplierId: string | null;
  voucherTypeId?: string;
  pointOfSale?: number;
  observations?: string;
  referralDiscount?: ReferralDiscount | null;
  applyReferralDiscount?: boolean;
};

export type Supplier = {
  id: string;
  name: string;
  debt: number;
};
