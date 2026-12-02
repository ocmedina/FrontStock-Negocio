-- Sell sealed bags and loose-weight portions from a single product.
-- Loose stock is stored as integer grams; sealed stock remains whole bags.

BEGIN;

ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS sells_by_weight BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS bag_weight_grams INTEGER,
  ADD COLUMN IF NOT EXISTS bulk_price_minorista NUMERIC(12, 2),
  ADD COLUMN IF NOT EXISTS bulk_price_mayorista NUMERIC(12, 2);

ALTER TABLE public.branch_stock
  ADD COLUMN IF NOT EXISTS loose_stock_grams BIGINT NOT NULL DEFAULT 0;

ALTER TABLE public.sale_items
  ADD COLUMN IF NOT EXISTS sale_presentation TEXT,
  ADD COLUMN IF NOT EXISTS bulk_weight_grams INTEGER;

ALTER TABLE public.products
  DROP CONSTRAINT IF EXISTS products_bag_weight_grams_check,
  ADD CONSTRAINT products_bag_weight_grams_check
    CHECK (bag_weight_grams IS NULL OR bag_weight_grams > 0),
  DROP CONSTRAINT IF EXISTS products_weight_sale_config_check,
  ADD CONSTRAINT products_weight_sale_config_check
    CHECK (
      NOT sells_by_weight
      OR (
        bag_weight_grams IS NOT NULL
        AND bulk_price_minorista IS NOT NULL
        AND bulk_price_mayorista IS NOT NULL
      )
    );

ALTER TABLE public.branch_stock
  DROP CONSTRAINT IF EXISTS branch_stock_loose_stock_grams_check,
  ADD CONSTRAINT branch_stock_loose_stock_grams_check
    CHECK (loose_stock_grams >= 0);

ALTER TABLE public.sale_items
  DROP CONSTRAINT IF EXISTS sale_items_bulk_weight_grams_check,
  ADD CONSTRAINT sale_items_bulk_weight_grams_check
    CHECK (bulk_weight_grams IS NULL OR bulk_weight_grams > 0),
  DROP CONSTRAINT IF EXISTS sale_items_sale_presentation_check,
  ADD CONSTRAINT sale_items_sale_presentation_check
    CHECK (sale_presentation IS NULL OR sale_presentation IN ('bag', 'bulk')),
  DROP CONSTRAINT IF EXISTS sale_items_bulk_presentation_weight_check,
  ADD CONSTRAINT sale_items_bulk_presentation_weight_check
    CHECK (sale_presentation IS DISTINCT FROM 'bulk' OR COALESCE(bulk_weight_grams > 0, false)),
  DROP CONSTRAINT IF EXISTS sale_items_bag_presentation_weight_check,
  ADD CONSTRAINT sale_items_bag_presentation_weight_check
    CHECK (sale_presentation IS DISTINCT FROM 'bag' OR bulk_weight_grams IS NULL),
  DROP CONSTRAINT IF EXISTS sale_items_bulk_quantity_check,
  ADD CONSTRAINT sale_items_bulk_quantity_check
    CHECK (sale_presentation IS DISTINCT FROM 'bulk' OR quantity = 1);

DO $migration$
DECLARE
  v_definition TEXT;
  v_old TEXT;
  v_new TEXT;
  v_signature REGPROCEDURE;
BEGIN
  v_signature := to_regprocedure(
    'public.finalize_sale_transaction(uuid,uuid,numeric,text,numeric,timestamptz,jsonb,boolean,jsonb,boolean,uuid,text,text,integer,text,numeric,numeric,jsonb,bigint,bigint)'
  );
  IF v_signature IS NULL THEN
    RAISE EXCEPTION 'No se encontró finalize_sale_transaction; ejecutá primero la migración de ventas vigente';
  END IF;

  v_definition := pg_get_functiondef(v_signature);

  v_old := $source$      promotion JSONB
    )
    ORDER BY product_id ASC$source$;
  v_new := $source$      promotion JSONB,
      sale_presentation TEXT,
      bulk_weight_grams INTEGER
    )
    ORDER BY product_id ASC$source$;
  IF length(v_definition) - length(replace(v_definition, v_old, '')) <> length(v_old) THEN
    RAISE EXCEPTION 'No se pudo adaptar finalize_sale_transaction: estructura de ítems inesperada';
  END IF;
  v_definition := replace(v_definition, v_old, v_new);

  v_old := $source$      subtotal_neto,
      iva_amount
    )
    VALUES (
      v_sale_id,
      v_item.product_id,
      v_item.quantity,
      COALESCE(v_item.price, 0),
      v_item.tax_rate_id,
      COALESCE(v_item.subtotal_neto, COALESCE(v_item.price, 0) * v_item.quantity),
      COALESCE(v_item.iva_amount, 0)
    );$source$;
  v_new := $source$      subtotal_neto,
      iva_amount,
      sale_presentation,
      bulk_weight_grams
    )
    VALUES (
      v_sale_id,
      v_item.product_id,
      v_item.quantity,
      COALESCE(v_item.price, 0),
      v_item.tax_rate_id,
      COALESCE(v_item.subtotal_neto, COALESCE(v_item.price, 0) * v_item.quantity),
      COALESCE(v_item.iva_amount, 0),
      v_item.sale_presentation,
      CASE WHEN v_item.sale_presentation = 'bulk' THEN v_item.bulk_weight_grams ELSE NULL END
    );$source$;
  IF length(v_definition) - length(replace(v_definition, v_old, '')) <> length(v_old) THEN
    RAISE EXCEPTION 'No se pudo adaptar finalize_sale_transaction: inserción de ítems inesperada';
  END IF;
  v_definition := replace(v_definition, v_old, v_new);

  v_old := $source$    SELECT name, sku INTO v_product_name, v_product_sku
    FROM public.products
    WHERE id = v_item.product_id;$source$;
  v_new := $source$    SELECT name, sku, sells_by_weight, bag_weight_grams
    INTO v_product_name, v_product_sku, v_bulk_sale, v_bag_weight_grams
    FROM public.products
    WHERE id = v_item.product_id;$source$;
  IF length(v_definition) - length(replace(v_definition, v_old, '')) <> length(v_old) THEN
    RAISE EXCEPTION 'No se pudo adaptar finalize_sale_transaction: consulta del producto inesperada';
  END IF;
  v_definition := replace(v_definition, v_old, v_new);

  v_old := $source$    -- Adjust branch stock (excluding bulk/suelto)
    IF NOT (
      COALESCE(LOWER(v_product_name), '') LIKE '%alimento suelto%'
      OR COALESCE(LOWER(v_product_name), '') LIKE '%alimento a granel%'
      OR UPPER(COALESCE(v_product_sku, '')) IN ('SUELTO', 'GRANEL')
    ) THEN$source$;
  v_new := $source$    -- Loose sales consume opened grams and open the minimum required bags.
    IF v_item.sale_presentation = 'bulk' THEN
      IF NOT COALESCE(v_bulk_sale, false)
         OR COALESCE(v_item.bulk_weight_grams, 0) <= 0
         OR COALESCE(v_bag_weight_grams, 0) <= 0 THEN
        RAISE EXCEPTION 'La venta suelta requiere un producto habilitado y un peso válido';
      END IF;
      IF v_resolved_branch_id IS NULL THEN
        RAISE EXCEPTION 'No se pudo determinar la sucursal de la venta suelta';
      END IF;

      INSERT INTO public.branch_stock (branch_id, product_id, stock, loose_stock_grams)
      VALUES (v_resolved_branch_id, v_item.product_id, 0, 0)
      ON CONFLICT (branch_id, product_id) DO NOTHING;

      SELECT COALESCE(stock, 0), COALESCE(loose_stock_grams, 0)
      INTO v_current_branch_stock, v_current_loose_stock
      FROM public.branch_stock
      WHERE branch_id = v_resolved_branch_id AND product_id = v_item.product_id
      FOR UPDATE;

      v_open_bag_count := CEIL(
        GREATEST(0, v_item.bulk_weight_grams - v_current_loose_stock)::NUMERIC
        / v_bag_weight_grams
      )::INTEGER;
      IF v_current_branch_stock < v_open_bag_count THEN
        RAISE EXCEPTION 'Stock insuficiente para vender % g de % (bolsas cerradas: %, suelto: % g)',
          v_item.bulk_weight_grams, v_product_name, v_current_branch_stock, v_current_loose_stock;
      END IF;

      IF v_open_bag_count > 0 THEN
        UPDATE public.branch_stock
        SET stock = stock - v_open_bag_count,
            loose_stock_grams = loose_stock_grams + (v_open_bag_count::BIGINT * v_bag_weight_grams)
        WHERE branch_id = v_resolved_branch_id AND product_id = v_item.product_id;

        INSERT INTO public.stock_movements (
          product_id, user_id, branch_id, movement_type, quantity,
          previous_stock, new_stock, reference_id, notes
        )
        VALUES (
          v_item.product_id, p_profile_id, v_resolved_branch_id, 'apertura_suelto',
          -v_open_bag_count, v_current_branch_stock, v_current_branch_stock - v_open_bag_count,
          v_sale_id::TEXT,
          'Apertura de ' || v_open_bag_count || ' bolsa(s) de ' || v_bag_weight_grams || ' g para venta suelta'
        );

        INSERT INTO public.stock_movements (
          product_id, user_id, branch_id, movement_type, quantity,
          previous_stock, new_stock, reference_id, notes
        )
        VALUES (
          v_item.product_id, p_profile_id, v_resolved_branch_id, 'apertura_suelto_gramos',
          (v_open_bag_count::BIGINT * v_bag_weight_grams)::INTEGER,
          v_current_loose_stock::INTEGER,
          (v_current_loose_stock + v_open_bag_count::BIGINT * v_bag_weight_grams)::INTEGER,
          v_sale_id::TEXT,
          'Ingreso al stock suelto de ' || (v_open_bag_count::BIGINT * v_bag_weight_grams) || ' g por apertura de bolsas'
        );
      END IF;

      INSERT INTO public.stock_movements (
        product_id, user_id, branch_id, movement_type, quantity,
        previous_stock, new_stock, reference_id, notes
      )
      VALUES (
        v_item.product_id, p_profile_id, v_resolved_branch_id, 'venta_suelto',
        -v_item.bulk_weight_grams,
        v_current_loose_stock + (v_open_bag_count::BIGINT * v_bag_weight_grams),
        v_current_loose_stock + (v_open_bag_count::BIGINT * v_bag_weight_grams) - v_item.bulk_weight_grams,
        v_sale_id::TEXT,
        'Venta de ' || v_item.bulk_weight_grams || ' g a granel'
      );

      UPDATE public.branch_stock
      SET loose_stock_grams = loose_stock_grams + (v_open_bag_count::BIGINT * v_bag_weight_grams) - v_item.bulk_weight_grams
      WHERE branch_id = v_resolved_branch_id AND product_id = v_item.product_id;
    ELSIF v_item.sale_presentation = 'bag' OR (v_item.sale_presentation IS NULL AND NOT (
      COALESCE(LOWER(v_product_name), '') LIKE '%alimento suelto%'
      OR COALESCE(LOWER(v_product_name), '') LIKE '%alimento a granel%'
      OR UPPER(COALESCE(v_product_sku, '')) IN ('SUELTO', 'GRANEL')
    )) THEN$source$;
  IF length(v_definition) - length(replace(v_definition, v_old, '')) <> length(v_old) THEN
    RAISE EXCEPTION 'No se pudo adaptar finalize_sale_transaction: ajuste de stock inesperado';
  END IF;
  v_definition := replace(v_definition, v_old, v_new);

  v_old := $source$  v_current_branch_stock INT;$source$;
  v_new := $source$  v_current_branch_stock INT;
  v_current_loose_stock BIGINT;
  v_open_bag_count INTEGER;
  v_bag_weight_grams INTEGER;
  v_bulk_sale BOOLEAN;$source$;
  IF length(v_definition) - length(replace(v_definition, v_old, '')) <> length(v_old) THEN
    RAISE EXCEPTION 'No se pudo adaptar finalize_sale_transaction: variables esperadas no encontradas';
  END IF;
  v_definition := replace(v_definition, v_old, v_new);

  EXECUTE v_definition;
END;
$migration$;

DO $migration$
DECLARE
  v_definition TEXT;
  v_old TEXT;
  v_new TEXT;
  v_signature REGPROCEDURE;
BEGIN
  v_signature := to_regprocedure('public.cancel_sale_transaction(uuid,uuid)');
  IF v_signature IS NULL THEN
    RAISE EXCEPTION 'No se encontró cancel_sale_transaction; ejecutá primero la migración de anulación de ventas';
  END IF;

  v_definition := pg_get_functiondef(v_signature);

  v_old := $source$    SELECT si.product_id, si.quantity, p.name, p.sku
    FROM public.sale_items si$source$;
  v_new := $source$    SELECT si.product_id, si.quantity, si.sale_presentation, si.bulk_weight_grams, p.name, p.sku
    FROM public.sale_items si$source$;
  IF length(v_definition) - length(replace(v_definition, v_old, '')) <> length(v_old) THEN
    RAISE EXCEPTION 'No se pudo adaptar cancel_sale_transaction: consulta de ítems inesperada';
  END IF;
  v_definition := replace(v_definition, v_old, v_new);

  v_old := $source$    -- Estos productos no descuentan inventario en finalize_sale_transaction.
    IF COALESCE(LOWER(v_item.name), '') LIKE '%alimento suelto%'
      OR COALESCE(LOWER(v_item.name), '') LIKE '%alimento a granel%'
      OR UPPER(COALESCE(v_item.sku, '')) IN ('SUELTO', 'GRANEL') THEN
      CONTINUE;
    END IF;$source$;
  v_new := $source$    IF COALESCE(v_item.bulk_weight_grams, 0) > 0 THEN
      IF v_sale.branch_id IS NULL THEN
        RAISE EXCEPTION 'No se puede devolver el suelto sin sucursal asociada';
      END IF;

      SELECT COALESCE(loose_stock_grams, 0) INTO v_previous_loose_stock
      FROM public.branch_stock
      WHERE branch_id = v_sale.branch_id AND product_id = v_item.product_id
      FOR UPDATE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'No se encontró el stock suelto para devolver la venta anulada';
      END IF;

      v_new_loose_stock := v_previous_loose_stock + v_item.bulk_weight_grams;
      UPDATE public.branch_stock
      SET loose_stock_grams = v_new_loose_stock
      WHERE branch_id = v_sale.branch_id AND product_id = v_item.product_id;

      INSERT INTO public.stock_movements (
        product_id, user_id, branch_id, movement_type, quantity,
        previous_stock, new_stock, reference_id, notes
      ) VALUES (
        v_item.product_id, p_actor_id, v_sale.branch_id, 'devolucion_suelto',
        v_item.bulk_weight_grams, v_previous_loose_stock, v_new_loose_stock, p_sale_id::TEXT,
        'Devolución de ' || v_item.bulk_weight_grams || ' g al stock suelto por anulación'
      );
      CONTINUE;
    END IF;

    -- These products do not decrement inventory in finalize_sale_transaction.
    IF v_item.sale_presentation IS NULL AND (
      COALESCE(LOWER(v_item.name), '') LIKE '%alimento suelto%'
      OR COALESCE(LOWER(v_item.name), '') LIKE '%alimento a granel%'
      OR UPPER(COALESCE(v_item.sku, '')) IN ('SUELTO', 'GRANEL')
    ) THEN
      CONTINUE;
    END IF;$source$;
  IF length(v_definition) - length(replace(v_definition, v_old, '')) <> length(v_old) THEN
    RAISE EXCEPTION 'No se pudo adaptar cancel_sale_transaction: bloque de anulación inesperado';
  END IF;
  v_definition := replace(v_definition, v_old, v_new);

  v_old := $source$  v_previous_stock INTEGER;
  v_new_stock INTEGER;
  v_restore_quantity INTEGER;$source$;
  v_new := $source$  v_previous_stock INTEGER;
  v_new_stock INTEGER;
  v_restore_quantity INTEGER;
  v_previous_loose_stock BIGINT;
  v_new_loose_stock BIGINT;$source$;
  IF length(v_definition) - length(replace(v_definition, v_old, '')) <> length(v_old) THEN
    RAISE EXCEPTION 'No se pudo adaptar cancel_sale_transaction: variables esperadas no encontradas';
  END IF;
  v_definition := replace(v_definition, v_old, v_new);

  EXECUTE v_definition;
END;
$migration$;

COMMIT;
