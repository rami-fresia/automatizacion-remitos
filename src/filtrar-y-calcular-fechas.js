/**
 * Nodo Code de n8n: "Filtrar y Calcular Fechas"
 * -------------------------------------------------
 * Entrada: todas las filas de la hoja "Clientes" (un ítem por fila).
 * Salida:  un ítem por cliente a facturar, con el body listo para la API de Zoho
 *          (estado = "EXITO"), o un ítem de error (estado = "ERROR_DATOS").
 *
 * Reglas de negocio:
 *  - Corre el día 25, pero el remito "vive" en el día 1 del mes siguiente.
 *  - Cobro a mes vencido: se factura el mes anterior a esa fecha de referencia.
 *  - Candado anti-duplicado: si `periodo_facturado` ya es el período actual
 *    (ej. "Noviembre de 2026"), el cliente se saltea.
 *  - Filas vacías (separadores en la planilla) se ignoran sin generar error.
 *  - `fecha_vencimiento` acepta un día del mes ("10"), una fecha fija
 *    ("15/05/2026") o vacío (usa la fecha del remito).
 *
 * `DateTime` es Luxon, disponible de forma global en los nodos Code de n8n.
 */

const now = DateTime.now().setZone('America/Argentina/Buenos_Aires');
// El remito se genera unos dias antes de fin de mes (dia 25), pero corresponde al dia 1 del mes siguiente.
const today = now.plus({ months: 1 }).startOf('month');

// REGLA DE NEGOCIO: Cobro a mes vencido. Restamos 1 mes a la fecha actual de ejecución.
const mesFacturar = today.minus({ months: 1 });
const nombreMes = mesFacturar.setLocale('es').toFormat('LLLL').replace(/^\w/, (c) => c.toUpperCase()); 

// TU NUEVO CANDADO LÓGICO Y ESTÉTICO (Ej: "Marzo de 2026")
const periodoFacturadoStr = `${nombreMes} de ${mesFacturar.year}`; 

// DESCRIPCIÓN PARA ZOHO (Ej: "Servicio de marketing Marzo")
const descripcionFinal = `Servicio de marketing ${nombreMes}`;

const resultados = [];

for (const item of $input.all()) {
  const json = item.json;
  const activo = String(json.activo || '').toUpperCase().trim();

  // 1. Ignorar inactivos
  if (activo !== 'TRUE') continue;

  // 2. Evitar duplicados. Ahora compara contra "Marzo de 2026".
  if (String(json.periodo_facturado || '').trim() === periodoFacturadoStr) continue;

  // 3. Validar datos mínimos
  if (!json.contact_id || !json.monto) {
    const filaVacia = !String(json.contact_id || '').trim() && !String(json.monto || '').trim() && !String(json.cliente_nombre || '').trim();
    if (filaVacia) continue; // fila separadora vacia: saltear sin ruido
    const faltan = [];
    if (!json.contact_id) faltan.push('contact_id');
    if (!json.monto) faltan.push('monto');
    resultados.push({ json: {
      cliente_nombre: json.cliente_nombre || '(sin nombre)',
      contact_id: json.contact_id || '',
      estado: 'ERROR_DATOS',
      detalle_error: 'Fila con datos incompletos. Falta(n): ' + faltan.join(', ')
    }});
    continue;
  }

  const currentDate = today.toFormat('yyyy-MM-dd');
  let expiryDate = '';
  const vencimientoRaw = String(json.fecha_vencimiento || '').trim();

  try {
    // 4. Lógica de cálculo de fecha de vencimiento
    if (/^\d{1,2}$/.test(vencimientoRaw)) {
      let dia = parseInt(vencimientoRaw);
      if (dia > today.daysInMonth) dia = today.daysInMonth;
      let calcDate = today.set({ day: dia });
      if (calcDate < today) calcDate = calcDate.plus({ months: 1 });
      expiryDate = calcDate.toFormat('yyyy-MM-dd');
    } else if (vencimientoRaw.includes('/')) {
      const parts = vencimientoRaw.split('/');
      expiryDate = parts.length === 3 
        ? `${parts[2]}-${parts[1].padStart(2, '0')}-${parts[0].padStart(2, '0')}`
        : vencimientoRaw;
    } else {
      expiryDate = vencimientoRaw || currentDate;
    }

    // 5. Estructura para Zoho
    resultados.push({
      json: {
        contact_id: json.contact_id,
        cliente_nombre: json.cliente_nombre,
        monto: json.monto,
        descripcion_remito: descripcionFinal, 
        periodo_para_sheets: periodoFacturadoStr, // <--- EXPORTAMOS EL TEXTO PARA SHEETS
        fecha_vencimiento_final: DateTime.fromISO(expiryDate).toFormat('dd/MM/yyyy'), 
        whatsapp: json.Whatsapp || '',
        estado: 'EXITO',
        zoho_body: {
          customer_id: String(json.contact_id),
          date: currentDate,
          expiry_date: expiryDate,
          line_items: [{
            description: descripcionFinal, // Esto va al PDF de Zoho
            rate: parseFloat(String(json.monto).replace(/[^0-9.]/g, '')),
            quantity: 1
          }],
          custom_fields: [{
            customfield_id: "<ZOHO_CUSTOMFIELD_ID_WHATSAPP>",
            value: json.Whatsapp || ''
          }]
        }
      }
    });
  } catch (err) {
    resultados.push({ json: {
      cliente_nombre: json.cliente_nombre || '(sin nombre)',
      contact_id: json.contact_id || '',
      estado: 'ERROR_DATOS',
      detalle_error: 'Error calculando fecha de vencimiento: ' + (err.message || String(err))
    }});
    continue;
  }
}

return resultados;
