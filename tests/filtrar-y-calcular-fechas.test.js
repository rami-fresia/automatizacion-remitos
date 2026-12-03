// Tests del nodo "Filtrar y Calcular Fechas".
// Ejecuta el código real del nodo (src/) simulando el entorno de n8n:
// `$input` con las filas de la planilla y `DateTime` (Luxon) con la fecha fijada.
// Uso: npm install && npm test

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { DateTime, Settings } = require('luxon');

const codigo = fs.readFileSync(path.join(__dirname, '../src/filtrar-y-calcular-fechas.js'), 'utf8');
const nodo = new Function('DateTime', '$input', codigo);

function ejecutar(fechaISO, filas) {
  const ms = DateTime.fromISO(fechaISO, { zone: 'America/Argentina/Buenos_Aires' }).toMillis();
  Settings.now = () => ms;
  const $input = { all: () => filas.map((json) => ({ json })) };
  return nodo(DateTime, $input).map((r) => r.json);
}

const base = { contact_id: '100', cliente_nombre: 'Cliente', monto: '150000', activo: 'TRUE' };
const CORRIDA = '2026-11-25T08:00:00'; // el cron corre el día 25 a las 08:00

test('factura a mes vencido: la corrida del 25/11 factura noviembre con fecha 01/12', () => {
  const [r] = ejecutar(CORRIDA, [base]);
  assert.equal(r.estado, 'EXITO');
  assert.equal(r.periodo_para_sheets, 'Noviembre de 2026');
  assert.equal(r.descripcion_remito, 'Servicio de marketing Noviembre');
  assert.equal(r.zoho_body.date, '2026-12-01');
});

test('el cambio de año se calcula bien (corrida del 25/12 factura diciembre)', () => {
  const [r] = ejecutar('2026-12-25T08:00:00', [base]);
  assert.equal(r.periodo_para_sheets, 'Diciembre de 2026');
  assert.equal(r.zoho_body.date, '2027-01-01');
});

test('candado anti-duplicado: si el período ya está facturado, se saltea', () => {
  const r = ejecutar(CORRIDA, [{ ...base, periodo_facturado: 'Noviembre de 2026' }]);
  assert.equal(r.length, 0);
});

test('un período anterior en el candado no bloquea la facturación', () => {
  const r = ejecutar(CORRIDA, [{ ...base, periodo_facturado: 'Octubre de 2026' }]);
  assert.equal(r.length, 1);
});

test('clientes inactivos se ignoran', () => {
  assert.equal(ejecutar(CORRIDA, [{ ...base, activo: 'FALSE' }]).length, 0);
  assert.equal(ejecutar(CORRIDA, [{ ...base, activo: '' }]).length, 0);
});

test('filas separadoras vacías se ignoran sin generar error', () => {
  const r = ejecutar(CORRIDA, [{ contact_id: '', monto: '', cliente_nombre: '', activo: 'TRUE' }]);
  assert.equal(r.length, 0);
});

test('fila incompleta genera ERROR_DATOS indicando qué falta', () => {
  const [r] = ejecutar(CORRIDA, [{ ...base, contact_id: '' }]);
  assert.equal(r.estado, 'ERROR_DATOS');
  assert.match(r.detalle_error, /contact_id/);
});

test('vencimiento como día del mes', () => {
  const [r] = ejecutar(CORRIDA, [{ ...base, fecha_vencimiento: '10' }]);
  assert.equal(r.zoho_body.expiry_date, '2026-12-10');
  assert.equal(r.fecha_vencimiento_final, '10/12/2026');
});

test('día 31 en un mes de 30 días se ajusta al último día', () => {
  const [r] = ejecutar('2026-10-25T08:00:00', [{ ...base, fecha_vencimiento: '31' }]); // remito de noviembre
  assert.equal(r.zoho_body.expiry_date, '2026-11-30');
});

test('vencimiento como fecha fija dd/mm/aaaa', () => {
  const [r] = ejecutar(CORRIDA, [{ ...base, fecha_vencimiento: '5/1/2027' }]);
  assert.equal(r.zoho_body.expiry_date, '2027-01-05');
});

test('sin vencimiento usa la fecha del remito', () => {
  const [r] = ejecutar(CORRIDA, [{ ...base, fecha_vencimiento: '' }]);
  assert.equal(r.zoho_body.expiry_date, '2026-12-01');
});

test('monto numérico se envía como número', () => {
  const [r] = ejecutar(CORRIDA, [base]);
  assert.equal(r.zoho_body.line_items[0].rate, 150000);
});

test.todo('monto con formato argentino ("1.500.000" o "$ 80.000,50") — ver "Limitaciones conocidas"');
