/**
 * Nodo Code de n8n: "Extraer ID y Validar"
 * -------------------------------------------------
 * Corre después del POST /estimates a Zoho Books (que tiene
 * onError = continueRegularOutput, así un fallo no corta el bucle).
 *
 * Si la respuesta trae `estimate.estimate_id`, el remito se creó: devuelve
 * estado "EXITO" con el ID y el número del remito.
 * Si no, devuelve estado "ERROR" con el mensaje de Zoho, para registrarlo
 * en la hoja Errores_API y seguir con el próximo cliente.
 *
 * Los datos del cliente se toman del ítem actual del bucle
 * ($('Bucle por Cliente1').item), porque la respuesta de Zoho no los trae.
 */

const response = $input.first().json;
// Usamos una referencia más estable al ítem actual del bucle
const clienteData = $('Bucle por Cliente1').item.json;

// VALIDACIÓN ROBUSTA: Si Zoho falla, response.estimate NO EXISTE.
const estimateId = response?.estimate?.estimate_id;

if (!estimateId) {
  return [{
    json: {
      contact_id: clienteData.contact_id,
      cliente_nombre: clienteData.cliente_nombre,
      monto: clienteData.monto,
      descripcion_para_log: clienteData.descripcion_remito, 
      periodo_para_sheets: clienteData.periodo_para_sheets, // <--- PUENTE PARA EL ERROR
      estado: "ERROR",
      detalle_error: response?.message || response?.code || JSON.stringify(response) || "Error desconocido en Zoho"
    }
  }];
}

// Si llegamos acá, es porque Zoho creó el remito con éxito.
return [{
  json: {
    contact_id: clienteData.contact_id,
    cliente_nombre: clienteData.cliente_nombre,
    monto: clienteData.monto,
    descripcion_para_log: clienteData.descripcion_remito, 
    periodo_para_sheets: clienteData.periodo_para_sheets, // <--- PUENTE PARA EL ÉXITO
    fecha_vencimiento_final: clienteData.fecha_vencimiento_final,
    whatsapp: clienteData.whatsapp,
    estimate_id: estimateId,
    estimate_number: response.estimate.estimate_number || 'S/N',
    estado: "EXITO"
  }
}];
