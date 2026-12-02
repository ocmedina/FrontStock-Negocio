-- Idempotent synchronization for operations created while the browser is offline.
-- Run after the branch-stock, sale, order, product, delivery confirmation, and delivery failure migrations.

BEGIN;

CREATE TABLE IF NOT EXISTS public.offline_sync_operations (
  profile_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  request_id UUID NOT NULL,
  operation_type TEXT NOT NULL,
  result JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (profile_id, request_id)
);

ALTER TABLE public.offline_sync_operations ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT ON public.offline_sync_operations TO authenticated;

DROP POLICY IF EXISTS "Users read their offline sync results" ON public.offline_sync_operations;
CREATE POLICY "Users read their offline sync results"
  ON public.offline_sync_operations
  FOR SELECT TO authenticated
  USING (profile_id = auth.uid());

DROP POLICY IF EXISTS "Users record their offline sync results" ON public.offline_sync_operations;
CREATE POLICY "Users record their offline sync results"
  ON public.offline_sync_operations
  FOR INSERT TO authenticated
  WITH CHECK (profile_id = auth.uid());

CREATE OR REPLACE FUNCTION public.sync_offline_operation(
  p_request_id UUID,
  p_operation_type TEXT,
  p_payload JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_user_id UUID := auth.uid();
  v_result JSONB;
  v_item JSONB;
  v_product JSONB;
  v_existing_product public.products%ROWTYPE;
  v_expected JSONB;
  v_branch_stock JSONB;
  v_product_id UUID;
  v_order_id UUID;
  v_customer_id UUID;
  v_branch_id BIGINT;
  v_quantity INTEGER;
  v_gift_quantity INTEGER;
  v_gift_product_id UUID;
  v_current_stock INTEGER;
  v_current_loose_stock BIGINT;
  v_product_name TEXT;
  v_product_sku TEXT;
  v_expected_stock INTEGER;
  v_expected_loose_stock BIGINT;
  v_new_stock INTEGER;
  v_new_loose_stock BIGINT;
  v_previous_stock INTEGER;
  v_user_role TEXT;
  v_user_branch_id BIGINT;
  v_affected_rows INTEGER;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Iniciá sesión para sincronizar las operaciones offline';
  END IF;
  IF p_request_id IS NULL OR p_payload IS NULL OR jsonb_typeof(p_payload) <> 'object' THEN
    RAISE EXCEPTION 'La operación offline está incompleta';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(v_user_id::TEXT || ':' || p_request_id::TEXT, 0));

  SELECT result INTO v_result
  FROM public.offline_sync_operations
  WHERE profile_id = v_user_id AND request_id = p_request_id;
  IF FOUND THEN
    RETURN v_result;
  END IF;

  CASE p_operation_type
    WHEN 'sale' THEN
      IF (p_payload->>'p_profile_id')::UUID IS DISTINCT FROM v_user_id THEN
        RAISE EXCEPTION 'La venta offline pertenece a otro usuario';
      END IF;

      v_result := public.finalize_sale_transaction(
        (p_payload->>'p_customer_id')::UUID,
        (p_payload->>'p_profile_id')::UUID,
        (p_payload->>'p_total_amount')::NUMERIC,
        p_payload->>'p_payment_method',
        (p_payload->>'p_amount_paid')::NUMERIC,
        (p_payload->>'p_created_at')::TIMESTAMPTZ,
        p_payload->'p_items',
        COALESCE((p_payload->>'p_use_mixed_payment')::BOOLEAN, false),
        COALESCE(p_payload->'p_payment_methods', '[]'::JSONB),
        COALESCE((p_payload->>'p_pay_to_supplier')::BOOLEAN, false),
        (p_payload->>'p_selected_supplier_id')::UUID,
        p_payload->>'p_customer_full_name',
        COALESCE(p_payload->>'p_voucher_type_id', 'FB'),
        COALESCE((p_payload->>'p_point_of_sale')::INTEGER, 1),
        p_payload->>'p_observations',
        COALESCE((p_payload->>'p_subtotal_neto')::NUMERIC, 0),
        COALESCE((p_payload->>'p_iva_amount')::NUMERIC, 0),
        COALESCE(p_payload->'p_iva_breakdown', '[]'::JSONB),
        (p_payload->>'p_register_id')::BIGINT,
        (p_payload->>'p_branch_id')::BIGINT
      );

      IF p_payload ? 'referral_discount_id' THEN
        PERFORM public.consume_referral_discount(
          (p_payload->>'referral_discount_id')::UUID,
          p_payload->>'referral_discount_role',
          (v_result->>'sale_id')::UUID
        );
      END IF;

    WHEN 'order' THEN
      IF (p_payload->>'profile_id')::UUID IS DISTINCT FROM v_user_id THEN
        RAISE EXCEPTION 'El pedido offline pertenece a otro usuario';
      END IF;
      IF p_payload->'items' IS NULL
        OR jsonb_typeof(p_payload->'items') <> 'array'
        OR jsonb_array_length(p_payload->'items') = 0 THEN
        RAISE EXCEPTION 'El pedido debe tener al menos un producto';
      END IF;

      v_order_id := (p_payload->>'order_id')::UUID;
      v_customer_id := (p_payload->>'customer_id')::UUID;
      v_branch_id := (p_payload->>'branch_id')::BIGINT;
      IF v_order_id IS NULL OR v_customer_id IS NULL OR v_branch_id IS NULL THEN
        RAISE EXCEPTION 'El pedido offline no tiene cliente, sucursal o identificador válido';
      END IF;

      FOR v_item IN SELECT value FROM jsonb_array_elements(p_payload->'items') LOOP
        v_product_id := (v_item->>'product_id')::UUID;
        v_quantity := (v_item->>'quantity')::INTEGER;
        IF v_product_id IS NULL OR COALESCE(v_quantity, 0) <= 0 THEN
          RAISE EXCEPTION 'El pedido contiene un producto o cantidad inválida';
        END IF;

        SELECT name, sku INTO v_product_name, v_product_sku
        FROM public.products
        WHERE id = v_product_id AND is_active = true;
        IF NOT FOUND THEN
          RAISE EXCEPTION 'El producto % ya no está disponible', v_product_id;
        END IF;

        IF NOT (
          COALESCE(LOWER(v_product_name), '') LIKE '%alimento suelto%'
          OR COALESCE(LOWER(v_product_name), '') LIKE '%alimento a granel%'
          OR UPPER(COALESCE(v_product_sku, '')) IN ('SUELTO', 'GRANEL')
        ) THEN
          SELECT stock INTO v_current_stock
          FROM public.branch_stock
          WHERE branch_id = v_branch_id AND product_id = v_product_id;
          IF COALESCE(v_current_stock, 0) < v_quantity THEN
            RAISE EXCEPTION
              'Stock insuficiente para el producto % en la sucursal %: disponible %, solicitado %',
              v_product_id, v_branch_id, COALESCE(v_current_stock, 0), v_quantity;
          END IF;

          v_gift_quantity := COALESCE((v_item->'promotion'->>'totalGiftQuantity')::INTEGER, 0);
          v_gift_product_id := NULLIF(v_item->'promotion'->>'giftProductId', '')::UUID;
          IF v_gift_quantity > 0 AND v_gift_product_id IS NOT NULL AND v_gift_product_id <> v_product_id THEN
            SELECT stock INTO v_current_stock
            FROM public.branch_stock
            WHERE branch_id = v_branch_id AND product_id = v_gift_product_id;
            IF COALESCE(v_current_stock, 0) < v_gift_quantity THEN
              RAISE EXCEPTION 'Stock insuficiente para el producto de regalo % al sincronizar el pedido', v_gift_product_id;
            END IF;
          ELSIF v_gift_quantity > 0 THEN
            SELECT stock INTO v_current_stock
            FROM public.branch_stock
            WHERE branch_id = v_branch_id AND product_id = v_product_id;
            IF COALESCE(v_current_stock, 0) < v_quantity + v_gift_quantity THEN
              RAISE EXCEPTION 'Stock insuficiente para las unidades de regalo del producto %', v_product_id;
            END IF;
          END IF;
        END IF;
      END LOOP;

      INSERT INTO public.orders (
        id, customer_id, profile_id, branch_id, total_amount, status,
        payment_method, amount_paid, amount_pending, scheduled_delivery_date, created_at
      )
      VALUES (
        v_order_id,
        v_customer_id,
        v_user_id,
        v_branch_id,
        (p_payload->>'total_amount')::NUMERIC,
        'pendiente',
        p_payload->>'payment_method',
        (p_payload->>'amount_paid')::NUMERIC,
        (p_payload->>'amount_pending')::NUMERIC,
        (p_payload->>'scheduled_delivery_date')::DATE,
        (p_payload->>'created_at')::TIMESTAMPTZ
      );

      FOR v_item IN SELECT value FROM jsonb_array_elements(p_payload->'items') LOOP
        INSERT INTO public.order_items (order_id, product_id, quantity, price, promotion)
        VALUES (
          v_order_id,
          (v_item->>'product_id')::UUID,
          (v_item->>'quantity')::INTEGER,
          (v_item->>'price')::NUMERIC,
          COALESCE(v_item->'promotion', '{"applied":false}'::JSONB)
        );
      END LOOP;

      IF COALESCE((p_payload->>'amount_pending')::NUMERIC, 0) > 0 THEN
        INSERT INTO public.payments (
          customer_id, order_id, type, amount, payment_method, comment, created_at, branch_id
        )
        VALUES (
          v_customer_id,
          v_order_id,
          'compra',
          (p_payload->>'amount_pending')::NUMERIC,
          p_payload->>'payment_method',
          'Pedido #' || LEFT(v_order_id::TEXT, 8) || ' - saldo pendiente',
          (p_payload->>'created_at')::TIMESTAMPTZ,
          v_branch_id
        );
      END IF;

      IF p_payload ? 'delivery_day' THEN
        UPDATE public.customers
        SET delivery_day = NULLIF(p_payload->>'delivery_day', '')
        WHERE id = v_customer_id;
      END IF;
      v_result := jsonb_build_object('order_id', v_order_id);

    WHEN 'product_create' THEN
      IF (p_payload->>'profile_id')::UUID IS DISTINCT FROM v_user_id THEN
        RAISE EXCEPTION 'El producto offline pertenece a otro usuario';
      END IF;
      v_product := p_payload->'product';
      v_product_id := (v_product->>'id')::UUID;
      IF v_product_id IS NULL THEN
        RAISE EXCEPTION 'El producto offline no tiene identificador';
      END IF;

      INSERT INTO public.products (
        id, sku, barcode, name, cost_price, price_minorista, price_mayorista,
        stock, brand_id, category_id, promotion, is_active, sells_by_weight,
        bag_weight_grams, bulk_price_minorista, bulk_price_mayorista
      )
      VALUES (
        v_product_id,
        v_product->>'sku',
        v_product->>'barcode',
        v_product->>'name',
        (v_product->>'cost_price')::NUMERIC,
        (v_product->>'price_minorista')::NUMERIC,
        (v_product->>'price_mayorista')::NUMERIC,
        COALESCE((v_product->>'stock')::INTEGER, 0),
        (v_product->>'brand_id')::BIGINT,
        (v_product->>'category_id')::BIGINT,
        COALESCE(v_product->'promotion', '{"enabled":false}'::JSONB),
        true,
        COALESCE((v_product->>'sells_by_weight')::BOOLEAN, false),
        (v_product->>'bag_weight_grams')::INTEGER,
        (v_product->>'bulk_price_minorista')::NUMERIC,
        (v_product->>'bulk_price_mayorista')::NUMERIC
      );

      FOR v_branch_stock IN SELECT value FROM jsonb_array_elements(p_payload->'branch_stocks') LOOP
        v_branch_id := (v_branch_stock->>'branch_id')::BIGINT;
        v_new_stock := COALESCE((v_branch_stock->>'stock')::INTEGER, 0);
        INSERT INTO public.branch_stock (branch_id, product_id, stock, loose_stock_grams, updated_at)
        VALUES (
          v_branch_id,
          v_product_id,
          v_new_stock,
          COALESCE((v_branch_stock->>'loose_stock_grams')::BIGINT, 0),
          now()
        );
        IF v_new_stock > 0 THEN
          INSERT INTO public.stock_movements (
            product_id, branch_id, user_id, movement_type, quantity,
            previous_stock, new_stock, reference_id, notes
          )
          VALUES (
            v_product_id, v_branch_id, v_user_id, 'stock_inicial', v_new_stock,
            0, v_new_stock, p_request_id::TEXT, 'Stock inicial sincronizado desde modo offline'
          );
        END IF;
        IF COALESCE((v_branch_stock->>'loose_stock_grams')::BIGINT, 0) > 0 THEN
          INSERT INTO public.stock_movements (
            product_id, branch_id, user_id, movement_type, quantity,
            previous_stock, new_stock, reference_id, notes
          )
          VALUES (
            v_product_id, v_branch_id, v_user_id, 'stock_inicial_suelto',
            (v_branch_stock->>'loose_stock_grams')::INTEGER, 0,
            (v_branch_stock->>'loose_stock_grams')::INTEGER, p_request_id::TEXT,
            'Stock inicial suelto en gramos sincronizado desde modo offline'
          );
        END IF;
      END LOOP;
      v_result := jsonb_build_object('product_id', v_product_id);

    WHEN 'product_update' THEN
      IF (p_payload->>'profile_id')::UUID IS DISTINCT FROM v_user_id THEN
        RAISE EXCEPTION 'La edición offline pertenece a otro usuario';
      END IF;
      v_product_id := (p_payload->>'product_id')::UUID;
      v_product := p_payload->'product';
      v_expected := p_payload->'expected';
      SELECT * INTO v_existing_product FROM public.products WHERE id = v_product_id FOR UPDATE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'El producto % ya no existe', v_product_id;
      END IF;
      IF v_existing_product.sku IS DISTINCT FROM v_expected->>'sku'
        OR v_existing_product.barcode IS DISTINCT FROM v_expected->>'barcode'
        OR v_existing_product.name IS DISTINCT FROM v_expected->>'name'
        OR v_existing_product.price_minorista IS DISTINCT FROM (v_expected->>'price_minorista')::NUMERIC
        OR v_existing_product.price_mayorista IS DISTINCT FROM (v_expected->>'price_mayorista')::NUMERIC
        OR v_existing_product.cost_price IS DISTINCT FROM (v_expected->>'cost_price')::NUMERIC
        OR v_existing_product.brand_id IS DISTINCT FROM (v_expected->>'brand_id')::BIGINT
        OR v_existing_product.category_id IS DISTINCT FROM (v_expected->>'category_id')::BIGINT
        OR COALESCE(v_existing_product.promotion, 'null'::JSONB)
          IS DISTINCT FROM COALESCE(v_expected->'promotion', 'null'::JSONB)
        OR v_existing_product.sells_by_weight IS DISTINCT FROM COALESCE((v_expected->>'sells_by_weight')::BOOLEAN, false)
        OR v_existing_product.bag_weight_grams IS DISTINCT FROM (v_expected->>'bag_weight_grams')::INTEGER
        OR v_existing_product.bulk_price_minorista IS DISTINCT FROM (v_expected->>'bulk_price_minorista')::NUMERIC
        OR v_existing_product.bulk_price_mayorista IS DISTINCT FROM (v_expected->>'bulk_price_mayorista')::NUMERIC THEN
        RAISE EXCEPTION 'El producto cambió en el servidor; revisá la edición antes de sincronizar';
      END IF;

      FOR v_branch_stock IN SELECT value FROM jsonb_array_elements(p_payload->'branch_stocks') LOOP
        v_branch_id := (v_branch_stock->>'branch_id')::BIGINT;
        v_expected_stock := COALESCE((v_branch_stock->>'expected_stock')::INTEGER, 0);
        INSERT INTO public.branch_stock (branch_id, product_id, stock, loose_stock_grams)
        VALUES (v_branch_id, v_product_id, 0, 0)
        ON CONFLICT (branch_id, product_id) DO NOTHING;

        SELECT COALESCE(stock, 0), COALESCE(loose_stock_grams, 0)
        INTO v_current_stock, v_current_loose_stock
        FROM public.branch_stock
        WHERE branch_id = v_branch_id AND product_id = v_product_id
        FOR UPDATE;
        v_expected_loose_stock := COALESCE(
          (v_branch_stock->>'expected_loose_stock_grams')::BIGINT,
          v_current_loose_stock
        );
        IF COALESCE(v_current_stock, 0) <> v_expected_stock THEN
          RAISE EXCEPTION 'El stock del producto cambió en la sucursal %; revisá el ajuste antes de sincronizar', v_branch_id;
        END IF;
        IF v_current_loose_stock <> v_expected_loose_stock THEN
          RAISE EXCEPTION 'El stock suelto del producto cambió en la sucursal %; revisá el ajuste antes de sincronizar', v_branch_id;
        END IF;
      END LOOP;

      UPDATE public.products
      SET sku = v_product->>'sku',
          barcode = v_product->>'barcode',
          name = v_product->>'name',
          cost_price = (v_product->>'cost_price')::NUMERIC,
          price_minorista = (v_product->>'price_minorista')::NUMERIC,
          price_mayorista = (v_product->>'price_mayorista')::NUMERIC,
          stock = COALESCE((p_payload->>'total_stock')::INTEGER, 0),
          brand_id = (v_product->>'brand_id')::BIGINT,
          category_id = (v_product->>'category_id')::BIGINT,
          promotion = COALESCE(NULLIF(v_product->'promotion', 'null'::JSONB), '{"enabled":false}'::JSONB),
          sells_by_weight = COALESCE((v_product->>'sells_by_weight')::BOOLEAN, false),
          bag_weight_grams = (v_product->>'bag_weight_grams')::INTEGER,
          bulk_price_minorista = (v_product->>'bulk_price_minorista')::NUMERIC,
          bulk_price_mayorista = (v_product->>'bulk_price_mayorista')::NUMERIC
      WHERE id = v_product_id;

      FOR v_branch_stock IN SELECT value FROM jsonb_array_elements(p_payload->'branch_stocks') LOOP
        v_branch_id := (v_branch_stock->>'branch_id')::BIGINT;
        v_new_stock := COALESCE((v_branch_stock->>'stock')::INTEGER, 0);
        v_expected_stock := COALESCE((v_branch_stock->>'expected_stock')::INTEGER, 0);
        SELECT COALESCE(loose_stock_grams, 0)
        INTO v_current_loose_stock
        FROM public.branch_stock
        WHERE branch_id = v_branch_id AND product_id = v_product_id
        FOR UPDATE;
        v_new_loose_stock := COALESCE(
          (v_branch_stock->>'loose_stock_grams')::BIGINT,
          v_current_loose_stock
        );
        v_expected_loose_stock := COALESCE(
          (v_branch_stock->>'expected_loose_stock_grams')::BIGINT,
          v_current_loose_stock
        );
        INSERT INTO public.branch_stock (branch_id, product_id, stock, loose_stock_grams, updated_at)
        VALUES (v_branch_id, v_product_id, v_new_stock, v_new_loose_stock, now())
        ON CONFLICT (branch_id, product_id)
        DO UPDATE SET stock = EXCLUDED.stock,
                      loose_stock_grams = EXCLUDED.loose_stock_grams,
                      updated_at = EXCLUDED.updated_at;
        IF v_new_stock <> v_expected_stock THEN
          INSERT INTO public.stock_movements (
            product_id, branch_id, user_id, movement_type, quantity,
            previous_stock, new_stock, reference_id, notes
          )
          VALUES (
            v_product_id, v_branch_id, v_user_id, 'ajuste_manual',
            v_new_stock - v_expected_stock, v_expected_stock, v_new_stock,
            p_request_id::TEXT, 'Ajuste manual sincronizado desde modo offline'
          );
        END IF;
        IF v_new_loose_stock <> v_expected_loose_stock THEN
          INSERT INTO public.stock_movements (
            product_id, branch_id, user_id, movement_type, quantity,
            previous_stock, new_stock, reference_id, notes
          )
          VALUES (
            v_product_id, v_branch_id, v_user_id, 'ajuste_manual_suelto',
            (v_new_loose_stock - v_expected_loose_stock)::INTEGER,
            v_expected_loose_stock::INTEGER, v_new_loose_stock::INTEGER,
            p_request_id::TEXT, 'Ajuste manual de stock suelto sincronizado desde modo offline (gramos)'
          );
        END IF;
      END LOOP;
      v_result := jsonb_build_object('product_id', v_product_id);

    WHEN 'delivery_confirm' THEN
      v_result := public.confirm_delivery_transaction(
        (p_payload->>'order_id')::UUID,
        (p_payload->>'branch_id')::BIGINT,
        (p_payload->>'amount_paid')::NUMERIC,
        p_payload->>'payment_method',
        COALESCE((p_payload->>'cash')::NUMERIC, 0),
        COALESCE((p_payload->>'transfer')::NUMERIC, 0),
        (p_payload->>'debt_item_id')::UUID,
        p_payload->>'debt_item_type'
      );

    WHEN 'delivery_failed' THEN
      v_order_id := (p_payload->>'order_id')::UUID;
      v_branch_id := (p_payload->>'branch_id')::BIGINT;
      IF v_order_id IS NULL OR v_branch_id IS NULL THEN
        RAISE EXCEPTION 'La entrega fallida no tiene pedido o sucursal';
      END IF;
      IF COALESCE(p_payload->>'reason', '') NOT IN (
        'cliente_ausente',
        'direccion_incorrecta',
        'falta_de_dinero',
        'rechazo_del_pedido',
        'otro'
      )
        OR length(COALESCE(p_payload->>'notes', '')) > 500 THEN
        RAISE EXCEPTION 'El motivo u observación de la entrega fallida no es válido';
      END IF;

      SELECT role, branch_id
        INTO v_user_role, v_user_branch_id
      FROM public.profiles
      WHERE id = v_user_id;
      IF v_user_role IS NULL THEN
        RAISE EXCEPTION 'Perfil de usuario no encontrado';
      END IF;
      IF v_user_role NOT IN ('administrador', 'supervendedor')
        AND v_user_branch_id IS DISTINCT FROM v_branch_id THEN
        RAISE EXCEPTION 'No tienes permiso para operar esta sucursal';
      END IF;

      UPDATE public.orders
      SET status = 'no_entregado',
          delivery_failure_reason = p_payload->>'reason',
          delivery_failure_notes = NULLIF(p_payload->>'notes', '')
      WHERE id = v_order_id
        AND branch_id = v_branch_id
        AND status = 'pendiente';
      GET DIAGNOSTICS v_affected_rows = ROW_COUNT;
      IF v_affected_rows = 0 THEN
        RAISE EXCEPTION 'El pedido ya no está pendiente o no pertenece a esta sucursal';
      END IF;
      v_result := jsonb_build_object('order_id', v_order_id, 'status', 'no_entregado');

    ELSE
      RAISE EXCEPTION 'Tipo de operación offline desconocido: %', p_operation_type;
  END CASE;

  INSERT INTO public.offline_sync_operations (profile_id, request_id, operation_type, result)
  VALUES (v_user_id, p_request_id, p_operation_type, v_result);

  RETURN v_result;
END;
$$;

GRANT EXECUTE ON FUNCTION public.sync_offline_operation(UUID, TEXT, JSONB) TO authenticated;

NOTIFY pgrst, 'reload schema';

COMMIT;
