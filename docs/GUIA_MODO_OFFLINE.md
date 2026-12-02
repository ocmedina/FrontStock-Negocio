# Guía de trabajo offline

## Requisito de base de datos

Antes de publicar esta versión, ejecutá `sql/11_offline_sync.sql` en el SQL Editor de Supabase, después de las migraciones existentes de sucursales, ventas, pedidos, productos, `sql/05_confirm_delivery_transaction.sql` y `sql/add_delivery_failure_reason.sql`. La función usa `finalize_sale_transaction`, `consume_referral_discount` y `confirm_delivery_transaction`. Si la migración no está aplicada, las operaciones nuevas no se podrán confirmar ni sincronizar.

Para habilitar ventas de alimento por bolsa o por peso, aplicá `sql/12_bulk_food_inventory.sql` después de las migraciones vigentes que crean o actualizan `finalize_sale_transaction` y `cancel_sale_transaction`. Si también habilitás el modo offline, ejecutá `sql/12_bulk_food_inventory.sql` antes de `sql/11_offline_sync.sql`: la migración offline usa las columnas de stock suelto que agrega la migración 12. Ambas deben estar aplicadas antes de usar estas funciones en la aplicación.

## Venta por bolsa y suelto

Los productos habilitados conservan las bolsas cerradas como unidades y llevan el alimento abierto en gramos por sucursal. En **Nueva venta**, elegí **Bolsas armadas** o **Suelto**; al vender por peso se ingresa una cantidad en kg, se cobra según el precio por kg y el servidor abre automáticamente las bolsas cerradas necesarias. Al anular la venta, los gramos vendidos vuelven al stock suelto y las bolsas abiertas permanecen abiertas.

## Preparación automática

Con sesión iniciada y una sucursal seleccionada, FrontStock prepara los datos offline automáticamente mientras hay conexión. También vuelve a prepararlos al cambiar de sucursal. El indicador **Modo offline** permite consultar el estado y usar **Preparar offline** para actualizar la copia manualmente.

La preparación incluye la planilla de reparto de la fecha actual, las deudas de pedidos del cliente y las pantallas principales, incluida la de reparto. Para usar otros días o fichas dinámicas de productos offline, abrilos previamente con conexión. Si es un dispositivo compatible, instalá FrontStock desde el navegador. El service worker solo se registra en producción y requiere HTTPS.

La preparación guarda en IndexedDB, en este dispositivo y para el usuario actual, los productos, el stock por sucursal, clientes, proveedores y datos auxiliares. La app conserva en caché las pantallas que se prepararon o visitaron.

## Qué se puede hacer sin conexión

- Consultar y buscar el catálogo guardado, incluyendo el stock que tenía cada sucursal al preparar los datos.
- Crear ventas y pedidos. Se guardan en la cola local y no se muestran como confirmados hasta sincronizar.
- Crear productos y editar productos existentes. Las ediciones registran los valores originales para detectar cambios concurrentes.
- En **Reparto**, consultar la planilla y los datos de cliente preparados, registrar una entrega con su cobro o indicar que no se pudo entregar. Se guardan localmente y quedan pendientes hasta que el servidor las valide.
- En **Reparto**, tomar pedidos con clientes y productos previamente descargados. Los pedidos aparecen como pendientes en este dispositivo y el servidor valida stock y datos al sincronizar.
- Al volver internet, la cola se sincroniza automáticamente; también se puede elegir **Sincronizar** en el panel. Si un registro requiere revisión, permanece guardado y bloquea los siguientes hasta que se resuelva o reintente.

## Límites importantes

- El stock offline es una copia y puede quedar desactualizado. Una venta se valida nuevamente en el servidor; si ya no hay stock, queda en revisión. Las ventas pendientes no emiten ticket ni comprobante fiscal hasta sincronizarse.
- Los pedidos se validan al sincronizar, pero el flujo actual no reserva ni descuenta stock al crearlos; ese comportamiento sigue ocurriendo al entregar el pedido. Otro dispositivo puede modificar el stock mientras estás offline.
- Un SKU duplicado, un producto eliminado o una edición de producto/stock que no coincida con los datos originales requiere resolver el conflicto en línea y luego reintentar.
- La cola no permite operar offline en otras áreas como compras, pagos, cancelaciones, importaciones masivas ni administración de productos por lote. Los listados históricos de ventas y pedidos necesitan conexión.
- En Reparto, cancelar, reprogramar, consultar el historial detallado e imprimir remitos requieren conexión. Offline se muestra la planilla guardada para la sucursal y fecha preparadas; solo se pueden elegir clientes y productos descargados previamente. Los cobros de facturas anteriores usan el saldo guardado y se vuelven a validar al sincronizar.
- La sesión debe haberse iniciado online y seguir disponible en el navegador. El modo offline no reemplaza el inicio de sesión ni permite validar permisos contra el servidor.
- Para entrar sin conexión, usa **Continuar con sesión guardada** en el login. Esto solo recupera una sesión iniciada anteriormente en ese navegador; no valida un usuario o contraseña nuevos. Los cambios de cuenta, roles o permisos requieren conexión.
- Los datos locales no están cifrados por FrontStock. Usá un dispositivo confiable, protegé su acceso y no borres los datos del sitio mientras haya operaciones pendientes.
