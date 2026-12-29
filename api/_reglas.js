// GENERADO desde kavak-service/Reglas.gs (pruebas/armar_sigue_tu_caso.py). No editar a mano: son las mismas reglas de siempre.
/**
 * KAVAK SERVICE — Reglas.gs
 * Reglas del seguimiento y del reagendamiento hecho por el CLIENTE. Son funciones PURAS (no usan SpreadsheetApp ni
 * Utilities): reciben datos y devuelven datos. Por eso se prueban en un navegador (prueba_service\tests\reglas_cliente_test_inline.html)
 * y el servidor usa EXACTAMENTE las mismas para mostrar los horarios y para validar la reserva: lo que el cliente ve libre
 * es lo mismo que el servidor acepta, y al revés.
 *
 * Fechas 'yyyy-MM-dd', horas 'HH:mm' (hora de Chile). Prefijo rg para no chocar con otras funciones del proyecto.
 *
 * Reglas del negocio:
 *  - No se atiende sábado ni domingo, aunque la hoja Parametros los tenga abiertos (solo lunes a viernes).
 *  - La nueva hora debe ser POSTERIOR a la que tenía el cliente (día y hora), y futura (con antelación mínima si es hoy).
 *  - Una sola cita a la vez por site; la colación y el horario de atención no se pueden reservar.
 *  - Solo se reagenda antes de que el auto llegue (AGENDADA u OT_CREADA).
 */

var RG_ESTADOS_REAGENDAR = ['AGENDADA', 'OT_CREADA'];
var RG_ESTADOS_ACTIVOS = ['AGENDADA', 'OT_CREADA', 'EN_TALLER', 'LISTO'];

// -------- fechas y horas --------

function rgMin_(s) { var a = String(s).split(':'); return parseInt(a[0], 10) * 60 + parseInt(a[1], 10); }
function rgHM_(m) { return ('0' + Math.floor(m / 60)).slice(-2) + ':' + ('0' + (m % 60)).slice(-2); }
function rgSumarDias_(iso, n) { var p = iso.split('-'); return new Date(Date.UTC(+p[0], +p[1] - 1, +p[2] + n)).toISOString().slice(0, 10); }
function rgDow_(iso) { var p = iso.split('-'); return new Date(Date.UTC(+p[0], +p[1] - 1, +p[2])).getUTCDay(); }
function rgEtiqueta_(iso) {
  var dn = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'], mn = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'], p = iso.split('-');
  return dn[rgDow_(iso)] + ' ' + parseInt(p[2], 10) + ' ' + mn[parseInt(p[1], 10) - 1];
}

// Días de calendario entre dos fechas ('yyyy-MM-dd'); negativo si `hasta` es anterior.
function rgDiasEntre_(desde, hasta) {
  var a = desde.split('-'), b = hasta.split('-');
  return Math.round((Date.UTC(+b[0], +b[1] - 1, +b[2]) - Date.UTC(+a[0], +a[1] - 1, +a[2])) / 86400000);
}

// Plazo mínimo del FORMULARIO: dias_minimos (por defecto 3) = 72 horas contando SOLO días hábiles (lunes a viernes): el sábado y el
// domingo no corren. Se cuenta desde este instante, no desde las 00:00.
// Devuelve el instante más temprano reservable, en minutos desde las 00:00 de `hoy` (ahoraMin = minuto actual del día).
function rgInstanteMinimo_(hoy, ahoraMin, horas) {
  var t = ahoraMin, falta = Math.round(horas * 60), dow0 = rgDow_(hoy);
  // Quien agenda un sábado o domingo cuenta como si hubiera agendado el viernes a primera hora: 72 h hábiles = hasta el miércoles a las 00:00.
  if (dow0 === 6) t = -1440; else if (dow0 === 0) t = -2 * 1440;
  while (falta > 0) {
    var dia = Math.floor(t / 1440), dow = rgDow_(rgSumarDias_(hoy, dia)), finDia = (dia + 1) * 1440;
    if (dow === 0 || dow === 6) { t = finDia; continue; }   // fin de semana: el plazo no corre
    var disp = finDia - t;
    if (falta <= disp) { t += falta; falta = 0; } else { falta -= disp; t = finDia; }
  }
  return t;
}

// Devuelve el minuto del día desde el cual se puede reservar `fecha`: una hora es válida si t >= este valor.
// Ej.: hoy martes 10 a las 18:00 → el viernes 13 solo desde las 18:00. Hoy jueves 10 a las 10:00 → el martes siguiente solo desde las 10:00
// (el fin de semana no cuenta). Un sábado o domingo → desde el miércoles, con todas sus horas.
function rgDesdeMinuto_(fecha, hoy, ahoraMin, p) {
  var dm = parseInt(p.dias_minimos, 10); if (isNaN(dm)) dm = 3;
  return rgInstanteMinimo_(hoy, ahoraMin, dm * 24) - rgDiasEntre_(hoy, fecha) * 1440;
}

// Días de atención: los de la hoja, pero NUNCA sábado (6) ni domingo (0). Si la hoja queda vacía o rara, lunes a viernes.
function rgDiasAbiertos_(p) {
  var d = String(p.dias_abiertos || '').split(',').map(function (x) { return parseInt(x, 10); }).filter(function (n) { return n >= 1 && n <= 5; });
  return d.length ? d : [1, 2, 3, 4, 5];
}

// -------- agenda del TALLER (Car Control) --------
// REGLA DEL NEGOCIO (de suma importancia): una cita de Kavak Service NUNCA se solapa con una cita del taller del mismo site.
// Las citas del taller viven en el documento de Car Control: "Citas Pendientes" (export con todas las citas agendadas, de hoy en
// adelante) y "Citas_Planificacion" (las del día, incluidas las creadas a mano). Una cita del taller no trae duración: se reserva
// `cita_taller_min` minutos (por defecto 60) desde su hora. Taller.gs las lee; acá solo hay reglas puras.

// 'Kavak Shiappaccasse' → 'DEPOT'; 'Kavak Mall Barrio Independencia' → 'MBI'; otro nombre → '' (sitio desconocido).
function rgUbicacionDeSite_(nombre) {
  var s = String(nombre || '').toLowerCase();
  if (/schiap|shiap|san bernardo|depot/.test(s)) return 'DEPOT';
  if (/independencia|mbi/.test(s)) return 'MBI';
  if (/vespucio|huechuraba/.test(s)) return 'VESPUCIO';   // site de días fijos: no lo bloquean las citas de los talleres
  return '';
}

// 'dd-MM-yyyy, H:mm' | 'dd/MM/yyyy H:mm' | 'yyyy-MM-dd HH:mm' → { fecha:'yyyy-MM-dd', hora:'HH:mm' } o null
function rgFechaHoraTaller_(v) {
  var s = String(v === undefined || v === null ? '' : v).trim(), m;
  m = /^(\d{1,2})[-\/](\d{1,2})[-\/](\d{4})[,\s]+(\d{1,2}):(\d{2})/.exec(s);
  if (m) return { fecha: m[3] + '-' + ('0' + m[2]).slice(-2) + '-' + ('0' + m[1]).slice(-2), hora: ('0' + m[4]).slice(-2) + ':' + m[5] };
  m = /^(\d{4})-(\d{2})-(\d{2})[ T,]+(\d{1,2}):(\d{2})/.exec(s);
  if (m) return { fecha: m[1] + '-' + m[2] + '-' + m[3], hora: ('0' + m[4]).slice(-2) + ':' + m[5] };
  return null;
}

// Matriz de "Citas Pendientes" (fila 1 = encabezados) → [{fecha, hora, ubicacion}]. Solo cuentan las de Estado = PENDIENTE y los
// tipos pedidos ('INGRESO' por defecto; '*' = todos). Devuelve null si falta la columna "Fecha agendada" (la hoja cambió: no se
// puede confiar en ella y quien llama debe tratarlo como "no se pudo leer la agenda del taller").
// aFechaHora: opcional, convierte una celda (puede ser un Date de Sheets) a { fecha, hora }.
function rgCitasTallerDesdeMatriz_(matriz, tipos, aFechaHora) {
  var out = [];
  if (!matriz || !matriz.length) return null;
  aFechaHora = aFechaHora || rgFechaHoraTaller_;
  var h = matriz[0].map(function (x) { return String(x).trim().toUpperCase(); });
  var col = function (n) { for (var i = 0; i < h.length; i++) if (h[i].indexOf(n) !== -1) return i; return -1; };
  var iFecha = col('FECHA AGENDADA'), iEstado = h.indexOf('ESTADO'), iTipo = h.indexOf('TIPO'), iShow = col('SHOWROOM');
  if (iFecha === -1) return null;
  var permitidos = String(tipos === undefined || tipos === null || tipos === '' ? 'INGRESO' : tipos).toUpperCase().split(',').map(function (x) { return x.trim(); }).filter(Boolean);
  var todos = permitidos.indexOf('*') > -1;
  for (var r = 1; r < matriz.length; r++) {
    var f = matriz[r];
    if (iEstado !== -1 && String(f[iEstado] || '').trim().toUpperCase() !== 'PENDIENTE') continue;
    if (iTipo !== -1 && !todos && permitidos.indexOf(String(f[iTipo] || '').trim().toUpperCase()) === -1) continue;
    var fh = aFechaHora(f[iFecha]);
    if (!fh) continue;
    out.push({ fecha: fh.fecha, hora: fh.hora, ubicacion: iShow !== -1 ? rgUbicacionDeSite_(f[iShow]) : '' });
  }
  return out;
}

// Matriz de "Citas_Planificacion" (las citas DEL DÍA del taller, también las creadas a mano) → [{fecha: hoy, hora, ubicacion}].
// aHora(celda) → 'HH:mm' y aFecha(celda) → 'yyyy-MM-dd' los pone quien lee la hoja (las celdas pueden ser Date de Sheets).
function rgCitasTallerDePlanificacion_(matriz, hoy, aHora, aFecha) {
  var out = [];
  if (!matriz || matriz.length < 2) return out;
  var h = matriz[0].map(function (x) { return String(x).trim().toLowerCase(); });
  var iEst = h.indexOf('estado_cita'), iHora = h.indexOf('hora_llegada'), iUb = h.indexOf('ubicacion'), iFc = h.indexOf('fecha_creacion');
  if (iHora === -1) return out;
  for (var r = 1; r < matriz.length; r++) {
    var f = matriz[r];
    if (iEst !== -1 && String(f[iEst] || '').trim().toUpperCase() === 'ELIMINADO') continue;
    if (iFc !== -1) { var fc = aFecha(f[iFc]); if (fc && fc !== hoy) continue; }   // son citas del día: una de un día anterior sin limpiar no cuenta
    var m = /^(\d{1,2}):(\d{2})/.exec(String(aHora(f[iHora]) || '').trim());
    if (!m) continue;
    out.push({ fecha: hoy, hora: ('0' + m[1]).slice(-2) + ':' + m[2], ubicacion: iUb !== -1 ? String(f[iUb] || '').trim().toUpperCase() : '' });
  }
  return out;
}

// Bloques [inicio, fin] (en minutos) que las citas del taller ocupan ese día en ese site. Una cita sin site conocido, o un site
// que no se reconoce, bloquea de todos modos (ante la duda NO se ofrece la hora).
function rgBloquesTaller_(citas, fecha, siteNombre, durMin) {
  var ub = rgUbicacionDeSite_(siteNombre), dur = parseInt(durMin, 10) > 0 ? parseInt(durMin, 10) : 60, out = [];
  (citas || []).forEach(function (c) {
    if (c.fecha !== fecha) return;
    if (c.ubicacion && ub && c.ubicacion !== ub) return;   // es de otro site
    var ini = rgMin_(c.hora);
    if (!isNaN(ini)) out.push([ini, ini + dur]);
  });
  return out;
}

// -------- agenda --------

// Horas de inicio que se ofrecen cada día (en minutos). Si Parametros trae `horas_service` (HH:mm separadas por coma: los bloques
// diarios de service, p. ej. 6 de 45 min), son EXACTAMENTE esas; si no, una cada `paso_min` entre la apertura y el cierre.
function rgHorasInicio_(p) {
  if (p._cerrado) return [];   // ese site no atiende ese día (ver rgPDia_)
  var lista = String(p.horas_service || '').split(',').map(function (x) { return x.trim(); })
    .filter(function (x) { return /^\d{1,2}:\d{2}$/.test(x); }).map(rgMin_)
    .filter(function (m, i, a) { return a.indexOf(m) === i; }).sort(function (a, b) { return a - b; });
  if (lista.length) return lista;
  var paso = parseInt(p.paso_min, 10) || 30, out = [];
  for (var t = rgMin_(p.hora_apertura); t < rgMin_(p.hora_cierre); t += paso) out.push(t);
  return out;
}

// -------- horario de cada site por día de la semana (pestaña "Horarios") --------
// Una agenda por día y por site. Cada fila: site_id, dia (1=lunes … 5=viernes), hora_primer (primer service), hora_almuerzo_ini,
// hora_almuerzo_fin, hora_retorno (primer service de la tarde), hora_ultima (última cita de la tarde) y cada_min (cada cuántos minutos
// parte un service; 60 = uno por hora). Cada service dura bloque_min (30).
//  - Mañana: desde el primer service, cada `cada_min`, mientras el service TERMINE antes de que empiece el almuerzo.
//  - Tarde: desde el retorno hasta la última cita (incluida).
//  - Las horas EN PUNTO (09:00, 10:00…) nunca se ofrecen: están reservadas para casos de garantía (parámetro excluir_en_punto, SI por defecto).
// Devuelve los minutos de inicio de los services de ese día.
function rgSlotsDeFila_(fila, dur, p) {
  var cada = parseInt(fila.cada_min, 10) || 60; if (cada < 15) cada = 15;
  var pri = rgMin_(fila.hora_primer), ai = rgMin_(fila.hora_almuerzo_ini), ret = rgMin_(fila.hora_retorno), ult = rgMin_(fila.hora_ultima), out = [], t;
  if (isNaN(pri) || isNaN(ai) || isNaN(ret) || isNaN(ult)) return [];
  for (t = pri; t + dur <= ai; t += cada) out.push(t);
  for (t = ret; t <= ult; t += cada) out.push(t);
  var sinPunto = String((p && p.excluir_en_punto) || 'SI').toUpperCase() !== 'NO';
  return out.filter(function (m, i, a) { return a.indexOf(m) === i && (!sinPunto || m % 60 !== 0); }).sort(function (a, b) { return a - b; });
}

// Copia de `p` ajustada al site y al día: horas de service, almuerzo, apertura y cierre de ESE día. Si la pestaña Horarios está vacía
// o no existe, devuelve p tal cual (el comportamiento de siempre). Si hay horarios pero ese site no atiende ese día, marca _cerrado.
// Feriados (Parametros → feriados, p. ej. 2027-01-01, 2027-04-02): esos días NO atiende ningún site. Acepta 2027-01-01 o 01/01/2027,
// y también una celda que la hoja haya convertido en fecha ("Fri Jan 01 2027 …").
function rgFeriado_(p, fecha) {
  var raw = String((p && p.feriados) || ''), meses = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ');
  var dos = function (n) { return ('0' + n).slice(-2); };
  var lista = [];
  raw.replace(/(\d{4})-(\d{2})-(\d{2})/g, function (m) { lista.push(m); return m; });
  raw.replace(/(\d{1,2})[\/-](\d{1,2})[\/-](\d{4})/g, function (m, d, mes, a) { lista.push(a + '-' + dos(mes) + '-' + dos(d)); return m; });
  raw.replace(/(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (\d{2}) (\d{4})/g, function (m, mes, d, a) { lista.push(a + '-' + dos(meses.indexOf(mes) + 1) + '-' + d); return m; });
  return lista.indexOf(String(fecha)) !== -1;
}

function rgPDia_(p, siteId, fecha) {
  if (rgFeriado_(p, fecha)) return Object.assign({}, p, { _cerrado: true });
  var hs = p.horarios;
  if (!hs || !hs.length) return p;
  var dow = rgDow_(fecha), dur = parseInt(p.bloque_min, 10) || 30, q = Object.assign({}, p);
  var fila = hs.filter(function (r) { return String(r.site_id) === String(siteId) && parseInt(r.dia, 10) === dow; })[0];
  var slots = fila ? rgSlotsDeFila_(fila, dur, p) : [];
  if (!slots.length) { q._cerrado = true; return q; }
  q.horas_service = slots.map(rgHM_).join(',');
  q.colacion_inicio = fila.hora_almuerzo_ini; q.colacion_fin = fila.hora_almuerzo_fin;
  q.hora_apertura = rgHM_(slots[0]); q.hora_cierre = rgHM_(slots[slots.length - 1] + dur);
  return q;
}

// PILOTO: máximo de citas de service por día y por site (parámetro max_citas_dia; vacío o 0 = sin límite). Con 1, apenas un cliente agenda
// ese día en ese site, el día completo queda bloqueado para los demás. Cuenta las no canceladas, sin contar la propia cita (al reagendar).
function rgDiaLleno_(filas, siteId, fecha, p, excluirCodigo) {
  var propio = p && p['max_citas_dia_' + siteId];   // límite propio de ese site (0 = sin límite); si no hay, el general
  var max = parseInt(propio !== undefined && String(propio).trim() !== '' ? propio : (p && p.max_citas_dia), 10);
  if (!(max > 0)) return false;
  var n = filas.filter(function (r) {
    return String(r.codigo) !== String(excluirCodigo) && String(r.site_id) === String(siteId) && String(r.fecha) === fecha && r.estado !== 'CANCELADA';
  }).length;
  return n >= max;
}

// Bloques ocupados del site ese día (colación incluida). No cuenta las canceladas ni la propia cita.
// taller (opcional) = { citas, dur, siteNombre }: suma también lo que ocupan las citas del taller de ese site.
function rgBloques_(filas, siteId, fecha, p, excluirCodigo, taller) {
  var b = [[rgMin_(p.colacion_inicio), rgMin_(p.colacion_fin)]];
  filas.forEach(function (r) {
    if (String(r.codigo) === String(excluirCodigo)) return;
    if (String(r.site_id) === String(siteId) && String(r.fecha) === fecha && r.estado !== 'CANCELADA' && r.hora_inicio && r.hora_fin) b.push([rgMin_(r.hora_inicio), rgMin_(r.hora_fin)]);
  });
  if (taller) rgBloquesTaller_(taller.citas, fecha, taller.siteNombre, taller.dur).forEach(function (x) { b.push(x); });
  if (rgDiaLleno_(filas, siteId, fecha, p, excluirCodigo)) b.push([0, 1440]);   // día completo bloqueado (límite de citas por día)
  return b;
}

function rgLibre_(ini, dur, bloques, p) {
  if (ini < rgMin_(p.hora_apertura) || ini + dur > rgMin_(p.hora_cierre)) return false;
  return bloques.every(function (x) { return !(ini < x[1] && ini + dur > x[0]); });
}

// ¿Puede el cliente reagendar este agendamiento? '' si sí; si no, el motivo.
function rgPuedeReagendar_(a, p) {
  if (!a) return 'No encontramos tu agendamiento.';
  if (a.estado === 'CANCELADA') return 'Este agendamiento está cancelado. Puedes agendar una nueva hora.';
  if (RG_ESTADOS_REAGENDAR.indexOf(a.estado) === -1) return 'Tu auto ya llegó al service, por eso la hora no se puede cambiar online.';
  var max = parseInt(p.reagendar_max, 10); if (isNaN(max)) max = 3;
  if ((parseInt(a.reagendamientos, 10) || 0) >= max) return 'Ya cambiaste esta cita ' + max + ' veces. Contáctanos para moverla otra vez.';
  return '';
}

// ¿Puede el cliente cancelar su cita? '' si sí; si no, el motivo. Solo el CLIENTE cancela (el taller y los KAM solo reagendan).
// Misma ventana que reagendar: antes de que el auto llegue al service. No tiene tope de veces: cancelar libera la hora.
function rgPuedeCancelar_(a) {
  if (!a) return 'No encontramos tu agendamiento.';
  if (a.estado === 'CANCELADA') return 'Este agendamiento ya estaba cancelado.';
  if (RG_ESTADOS_REAGENDAR.indexOf(a.estado) === -1) return 'Tu auto ya llegó al service, por eso la cita no se puede cancelar online.';
  return '';
}

// -------- ayuda del cliente (botón "Necesito ayuda": alerta a Slack) --------
var RG_AYUDA_MAX_CARACTERES = 300, RG_AYUDA_REPETIDO_HORAS = 0.25, RG_AYUDA_TOPE_POR_HORA = 3;

// Mensaje opcional del cliente: sin caracteres de control, espacios compactados y máximo 300 caracteres.
function rgLimpiarMensajeAyuda_(s) {
  return String(s === undefined || s === null ? '' : s).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, RG_AYUDA_MAX_CARACTERES);
}

// Horas entre dos instantes 'yyyy-MM-dd HH:mm:ss' (hora de pared). NaN si alguno no se entiende.
function rgHorasEntreTxt_(desde, hasta) {
  function ms(s) { var m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/.exec(String(s || '')); return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0)) : NaN; }
  return (ms(hasta) - ms(desde)) / 3600000;
}

// ¿Se envía la alerta a Slack? Devuelve 'enviar' | 'repetido' | 'limite'.
//   repetido: igual a la última alerta (mismo mensaje) hecha hace menos de 15 minutos.
//   limite:   ya se enviaron 3 alertas de esta patente en la última hora (un mensaje distinto SÍ se envía, hasta ese tope).
// a.ayuda_hist guarda los instantes de las últimas alertas separados por '|'; a.ayuda_en la última; a.ayuda_mensaje su mensaje.
function rgDecidirAyuda_(a, mensaje, ahora) {
  var hist = String(a.ayuda_hist || '').split('|').filter(Boolean);
  if (a.ayuda_en && hist.indexOf(String(a.ayuda_en)) === -1) hist.push(String(a.ayuda_en));
  var ultimaHoras = a.ayuda_en ? rgHorasEntreTxt_(a.ayuda_en, ahora) : NaN;
  if (!isNaN(ultimaHoras) && ultimaHoras < RG_AYUDA_REPETIDO_HORAS && rgLimpiarMensajeAyuda_(a.ayuda_mensaje) === rgLimpiarMensajeAyuda_(mensaje)) return 'repetido';
  var recientes = hist.filter(function (t) { var h = rgHorasEntreTxt_(t, ahora); return !isNaN(h) && h < 1; });
  return recientes.length >= RG_AYUDA_TOPE_POR_HORA ? 'limite' : 'enviar';
}

// Días fijos de un site (Parametros → fechas_<site_id>, p. ej. fechas_site-3 = 2026-12-15,2026-12-22): ese site atiende SOLO esos días.
// null = sin restricción. Si la celda tiene texto pero ninguna fecha válida, devuelve [] (el site queda cerrado, nunca abierto por error).
function rgFechasFijas_(p, siteId) {
  var raw = String((p && p['fechas_' + siteId]) || '').trim();
  if (!raw) return null;
  return raw.split(/[\s,;]+/).filter(function (x) { return /^\d{4}-\d{2}-\d{2}$/.test(x); }).filter(function (x, i, a) { return a.indexOf(x) === i; }).sort();
}

// Días en que se puede reagendar: desde el día de la cita actual (o hoy, si esa ya pasó), solo días de atención.
// etaDesde (opcional, 'yyyy-MM-dd'): primer día permitido según la llegada de los repuestos; si es posterior, manda (ver rgEtaDesde_).
function rgFechas_(a, p, hoy, etaDesde) {
  var desde = a.fecha > hoy ? a.fecha : hoy, ab = rgDiasAbiertos_(p), n = parseInt(p.dias_visibles, 10) || 14, out = [];
  if (etaDesde && etaDesde > desde) desde = etaDesde;
  var fijas = rgFechasFijas_(p, a.site_id);
  if (fijas) {   // site de días fijos: solo esos días (sin la ventana de dias_visibles)
    fijas.forEach(function (f) { if (f >= desde && ab.indexOf(rgDow_(f)) > -1 && !rgPDia_(p, a.site_id, f)._cerrado) out.push({ iso: f, label: rgEtiqueta_(f) }); });
    return out;
  }
  for (var i = 0; i < n; i++) {
    var f = rgSumarDias_(desde, i);
    if (ab.indexOf(rgDow_(f)) > -1 && !rgPDia_(p, a.site_id, f)._cerrado) out.push({ iso: f, label: rgEtiqueta_(f) });   // y que ese site atienda ese día
  }
  return out;
}

// Horas de un día con su disponibilidad REAL para esta cita:
//  - libre de otras citas del site, fuera de colación y dentro del horario;
//  - el mismo día de la cita actual, solo horas POSTERIORES a la actual;
//  - hoy, solo horas con al menos `antelacion_min` minutos desde ahora.
//  - nunca se cruza con una cita del TALLER de ese site (taller = { citas, dur }; ver rgBloquesTaller_).
function rgHoras_(a, fecha, dur, filas, p, hoy, ahoraMin, taller) {
  p = rgPDia_(p, a.site_id, fecha);   // horario del site para ESE día de la semana
  var bloques = rgBloques_(filas, a.site_id, fecha, p, a.codigo, taller ? { citas: taller.citas, dur: taller.dur, siteNombre: a.site } : null), orig = rgMin_(a.hora_inicio);
  var antel = parseInt(p.antelacion_min, 10); if (isNaN(antel)) antel = 60;
  var out = [];
  rgHorasInicio_(p).forEach(function (t) {
    var libre = rgLibre_(t, dur, bloques, p);
    if (fecha < hoy || fecha < a.fecha) libre = false;   // nunca en el pasado ni antes del día de la cita actual
    if (libre && fecha === a.fecha && !(t > orig)) libre = false;
    if (libre && fecha === hoy && t < ahoraMin + antel) libre = false;
    out.push({ hora: rgHM_(t), libre: libre });
  });
  return out;
}

// Todo lo que pinta la pantalla en una sola respuesta: fechas (con cuántas horas libres tiene cada una) y las horas de cada fecha.
function rgOpciones_(a, dur, filas, p, hoy, ahoraMin, taller, etaDesde) {
  var horas = {}, fechas = rgFechas_(a, p, hoy, etaDesde).map(function (f) {
    var hs = rgHoras_(a, f.iso, dur, filas, p, hoy, ahoraMin, taller);
    horas[f.iso] = hs;
    return { iso: f.iso, label: f.label, libres: hs.filter(function (h) { return h.libre; }).length };
  });
  return { fechas: fechas, horas: horas };
}

// Validación de la reserva: usa las MISMAS reglas que el listado. '' si se puede.
function rgValidarSlot_(a, fecha, hora, dur, filas, p, hoy, ahoraMin, taller, etaDesde) {
  if (!rgFechas_(a, p, hoy, etaDesde).some(function (f) { return f.iso === fecha; })) return 'Esa fecha no está disponible. Elige otra.';
  if (!/^\d{2}:\d{2}$/.test(String(hora || ''))) return 'Elige una hora.';
  var h = rgHoras_(a, fecha, dur, filas, p, hoy, ahoraMin, taller).filter(function (x) { return x.hora === hora; })[0];
  if (!h) return 'Esa hora no está en la agenda. Elige otra.';
  if (!h.libre) return 'Esa hora ya no está disponible. Elige otra.';
  return '';
}

// -------- ETA de los repuestos (hoja ETA de Car Control) --------

function rgNombreRepuesto_(s) { return String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/\s+/g, ' ').trim(); }
function rgPatrones_(txt) { return String(txt || '').split('|').map(rgNombreRepuesto_).filter(Boolean); }
function rgParseFechaTxt_(v) {
  var s = String(v === undefined || v === null ? '' : v).trim();
  var m = /^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})/.exec(s);
  if (m) return m[3] + '-' + ('0' + m[2]).slice(-2) + '-' + ('0' + m[1]).slice(-2);
  m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  return m ? m[1] + '-' + m[2] + '-' + m[3] : '';
}

// Matriz de la hoja ETA (fila 1 = encabezados) → { PATENTE: [{item, fce, creacion, recibido}] }. Solo los repuestos del servicio
// (nombre COMPLETO, así "FILTRO DE ACEITE" no se confunde con otros) y sin los cancelados. parseFecha convierte la celda a 'yyyy-MM-dd'.
function rgEtaDesdeMatriz_(matriz, patrones, parseFecha) {
  var out = {};
  if (!matriz || matriz.length < 2) return out;
  parseFecha = parseFecha || rgParseFechaTxt_;
  var h = matriz[0].map(function (x) { return String(x).trim(); });
  var iPlaca = h.indexOf('Placa'), iItem = h.indexOf('Item'), iFce = h.indexOf('FCE'), iSt = h.indexOf('Status'), iCre = h.indexOf('Fecha Creacion OC');
  if (iPlaca === -1 || iFce === -1) return out;
  for (var i = 1; i < matriz.length; i++) {
    var row = matriz[i], pat = String(row[iPlaca] || '').trim().toUpperCase();
    if (!pat) continue;
    var st = iSt !== -1 ? String(row[iSt] || '').trim() : '';
    if (/^cancel/i.test(st)) continue;
    var item = iItem !== -1 ? String(row[iItem] || '').trim() : '';
    if (patrones && patrones.length && patrones.indexOf(rgNombreRepuesto_(item)) === -1) continue;
    (out[pat] = out[pat] || []).push({ item: item, fce: parseFecha(row[iFce]), creacion: iCre !== -1 ? parseFecha(row[iCre]) : '', recibido: /^recibid/i.test(st) });
  }
  return out;
}

// Primer día en que se puede reagendar según los repuestos de esta cita: el día de llegada del último repuesto que falta + `margenDias`
// (reagendar_dias_despues_eta, 1 por defecto). '' si no hay repuestos pendientes con fecha: entonces el ETA no limita nada.
// Solo cuentan las OC creadas desde que se agendó. etaMap = { PATENTE: [{item, fce, creacion, recibido}] }.
function rgEtaDesde_(a, etaMap, margenDias) {
  var desde = String(a.creado_en || '').slice(0, 10), max = '';
  (etaMap[rgPatente_(a.patente)] || []).forEach(function (x) {
    if (x.recibido || !x.fce) return;
    if (x.creacion && desde && x.creacion < desde) return;
    if (x.fce > max) max = x.fce;
  });
  if (!max) return '';
  var m = parseInt(margenDias, 10); if (isNaN(m)) m = 1;
  return rgSumarDias_(max, m);
}

// -------- vouchers y links --------

// filas = pestaña Vouchers ([{patente, correo_cliente, fecha_envio}]). ¿Esa patente tiene un voucher enviado?
function rgVoucherRegistrado_(filas, patente) {
  var pat = rgPatente_(patente);
  if (!rgPatenteValida_(pat)) return false;
  return filas.some(function (r) { return rgPatente_(r.patente) === pat; });
}

// La cita vigente (agendada, con OT, en el taller o lista; no cancelada ni entregada) de esa patente, o null. Un voucher = un service a la vez.
function rgCitaVigenteDePatente_(filas, patente) {
  var pat = rgPatente_(patente);
  return filas.filter(function (r) { return rgPatente_(r.patente) === pat && RG_ESTADOS_ACTIVOS.indexOf(r.estado) > -1; })[0] || null;
}

// Link directo a "Seguir mi service" para los correos: en Sigue tu caso (url_sigue_tu_caso) con la patente ya cargada; si no está
// configurado, la página de seguimiento de Apps Script. '' si no hay ninguna URL.
function rgLinkSeguimiento_(p, patente, urlAppsScript) {
  var pat = rgPatente_(patente), base = String((p && p.url_sigue_tu_caso) || '').trim();
  if (base) return base + (base.indexOf('?') > -1 ? '&' : '?') + 'vista=service&tab=seguir&patente=' + encodeURIComponent(pat);
  var u = String(urlAppsScript || '').trim();
  return u ? u + (u.indexOf('?') > -1 ? '&' : '?') + 'pagina=seguimiento' : '';
}

// Ubicación exacta de cada site (la ve el cliente en los correos y en Seguir mi service). Manda la columna `direccion` de la pestaña Sites;
// si la hoja no la tiene (o está vacía) se usa esta, por id de site.
var RG_DIRECCIONES_DEFECTO = {
  'site-1': 'Av. Lonquén 13070, San Bernardo, Región Metropolitana',
  'site-2': 'Mall Barrio Independencia'
};
function rgDireccionSite_(siteId, sitesFilas) {
  var f = (sitesFilas || []).filter(function (x) { return String(x.id) === String(siteId); })[0];
  var d = f && String(f.direccion || '').trim();
  return d || RG_DIRECCIONES_DEFECTO[String(siteId)] || '';
}

// Link para agendar de nuevo (correo de cita cancelada): la pestaña "Agendar service" de Sigue tu caso; si no hay, la página de Apps Script (que abre el formulario).
function rgLinkAgendar_(p, urlAppsScript) {
  var base = String((p && p.url_sigue_tu_caso) || '').trim();
  if (base) return base + (base.indexOf('?') > -1 ? '&' : '?') + 'vista=service&tab=agendar';
  return String(urlAppsScript || '').trim();
}

// -------- búsqueda del seguimiento --------

function rgPatente_(s) { return String(s || '').toUpperCase().replace(/[\s.\-]/g, ''); }
function rgPatenteValida_(p) { return /^[A-Z]{2}\d{4}$/.test(p) || /^[A-Z]{4}\d{2}$/.test(p); }

// Entre varias citas de una patente, la que importa: la vigente más reciente; si no hay, la última.
function rgElegirDePatente_(filas, patente) {
  var mias = filas.filter(function (r) { return rgPatente_(r.patente) === patente; });
  if (!mias.length) return null;
  var porReciente = function (a, b) { return String(b.creado_en || '') < String(a.creado_en || '') ? -1 : 1; };
  var activas = mias.filter(function (r) { return RG_ESTADOS_ACTIVOS.indexOf(r.estado) > -1; }).sort(porReciente);
  return (activas.length ? activas : mias.sort(porReciente))[0];
}

// El cliente consulta SOLO con su patente. Devuelve la cita vigente más reciente (o la última si no hay vigentes), o null.
function rgBuscarPatente_(filas, consulta) {
  var pat = rgPatente_(consulta);
  if (!rgPatenteValida_(pat)) return null;
  var f = rgElegirDePatente_(filas, pat);
  return f ? { tipo: 'patente', fila: f } : null;
}

// -------- Sigue tu service: en qué paso va el cliente --------
//   1 Agendamiento → 2 Espera de repuesto → 3 Repuestos recibidos → 4 Día de la cita → 5 Service completado
// El paso 3 se activa cuando el KAM CONFIRMA que los repuestos llegaron (repuestosOk), aunque la cita sea en unos días.
function rgPasoSeguimiento_(estado, fecha, hoy, repuestosOk) {
  if (estado === 'LISTO' || estado === 'ENTREGADO') return 5;
  if (estado === 'EN_TALLER' || (fecha && fecha <= hoy)) return 4;
  if (estado === 'OT_CREADA') return repuestosOk ? 3 : 2;
  return 1;
}

export {
  RG_AYUDA_MAX_CARACTERES,
  RG_AYUDA_REPETIDO_HORAS,
  RG_AYUDA_TOPE_POR_HORA,
  RG_DIRECCIONES_DEFECTO,
  RG_ESTADOS_ACTIVOS,
  RG_ESTADOS_REAGENDAR,
  rgBloquesTaller_,
  rgBloques_,
  rgBuscarPatente_,
  rgCitaVigenteDePatente_,
  rgCitasTallerDePlanificacion_,
  rgCitasTallerDesdeMatriz_,
  rgDecidirAyuda_,
  rgDesdeMinuto_,
  rgDiaLleno_,
  rgDiasAbiertos_,
  rgDiasEntre_,
  rgDireccionSite_,
  rgDow_,
  rgElegirDePatente_,
  rgEtaDesdeMatriz_,
  rgEtaDesde_,
  rgEtiqueta_,
  rgFechaHoraTaller_,
  rgFechasFijas_,
  rgFechas_,
  rgFeriado_,
  rgHM_,
  rgHorasEntreTxt_,
  rgHorasInicio_,
  rgHoras_,
  rgInstanteMinimo_,
  rgLibre_,
  rgLimpiarMensajeAyuda_,
  rgLinkAgendar_,
  rgLinkSeguimiento_,
  rgMin_,
  rgNombreRepuesto_,
  rgOpciones_,
  rgPDia_,
  rgParseFechaTxt_,
  rgPasoSeguimiento_,
  rgPatenteValida_,
  rgPatente_,
  rgPatrones_,
  rgPuedeCancelar_,
  rgPuedeReagendar_,
  rgSlotsDeFila_,
  rgSumarDias_,
  rgUbicacionDeSite_,
  rgValidarSlot_,
  rgVoucherRegistrado_
};
