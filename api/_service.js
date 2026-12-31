// Kavak Service para el cliente. Mismas respuestas que la API anterior (kavak-service/Api.gs), con los datos en Supabase.
// Aquí se calcula QUÉ horas se ofrecen (reglas de _reglas.js); la base impide dobles reservas y cambios no permitidos.
import * as R from "./_reglas.js";
import { OPC_MOTIVO, OPC_DETALLE, OPC_SITE } from "./_encuesta.js";

const ZONA = "America/Santiago";
export const MINUTOS_ETA = 30;        // copia de la ETA más vieja que esto: no se ofrecen fechas para reagendar
export const MINUTOS_TALLER = 360;    // copia de la agenda del taller más vieja que esto: no se ofrecen horas (mismo límite de siempre)

export const MSG_SIN_VOUCHER = "Lo lamentamos, no tenemos registros de un service para tu patente.";
const MSG_SIN_TALLER = "No pudimos revisar la agenda del taller en este momento. Inténtalo de nuevo en unos minutos o contáctanos.";
const MSG_SIN_ETA = "No pudimos revisar la llegada de tus repuestos en este momento. Inténtalo de nuevo en unos minutos o contáctanos.";
const MSG_SIN_CITA = "No encontramos un agendamiento con esa patente.";
const MSG_PATENTE = "La patente no es válida. Ejemplos: BCDF12 o AB1234.";

// Fecha y minuto actuales en Chile.
export function ahoraChile(instante = new Date()) {
  const o = {};
  new Intl.DateTimeFormat("en-CA", { timeZone: ZONA, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
    .formatToParts(instante).forEach(x => { o[x.type] = x.value; });
  return { hoy: `${o.year}-${o.month}-${o.day}`, minuto: Number(o.hour) * 60 + Number(o.minute) };
}

const q = encodeURIComponent;
const emailValido = e => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);
const falla = (error, extra) => ({ ok: false, error, ...(extra || {}) });

// ---------- datos ----------

async function configuracion(db) {
  const filas = await db.leer("ks_config", "select=clave,valor");
  const c = {};
  filas.forEach(f => { c[f.clave] = f.valor; });
  if (!c.parametros || !c.servicios || !c.sites) throw new Error("Falta la copia de la configuración (ksSincronizar).");
  const activos = lista => lista.filter(x => String(x.activo).toUpperCase() === "SI");
  return { p: { ...c.parametros, horarios: c.horarios || [] }, servicios: activos(c.servicios), todosLosServicios: c.servicios, sites: activos(c.sites), todosLosSites: c.sites };
}

// Copia de ETA o taller, o null si no existe o está atrasada.
async function copia(db, origen, maxMinutos) {
  const f = (await db.leer("ks_copias", `select=datos,copiado_en&origen=eq.${origen}`))[0];
  if (!f || (Date.now() - new Date(f.copiado_en).getTime()) / 60000 > maxMinutos) return null;
  return f.datos;
}

async function tallerDe(db, siteNombre, p) {
  const citas = await copia(db, "citas_taller", MINUTOS_TALLER);
  if (!citas) return null;
  return { citas, dur: parseInt(p.cita_taller_min, 10) || parseInt(p.bloque_min, 10) || 60, siteNombre };
}

const citasDelSite = (db, siteId, desde) =>
  db.leer("ks_agendamientos_texto", `select=codigo,site_id,fecha,hora_inicio,hora_fin,estado&site_id=eq.${q(siteId)}&fecha=gte.${desde}&order=fecha,hora_inicio&limit=1000`);

async function citasDePatente(db, patente) {
  const pat = R.rgPatente_(patente);
  if (!R.rgPatenteValida_(pat)) return [];
  return db.leer("ks_agendamientos_texto", `select=*&patente=eq.${pat}&order=creado_en.desc&limit=50`);
}

async function citaDe(db, patente) {
  const hit = R.rgBuscarPatente_(await citasDePatente(db, patente), patente);
  return hit ? hit.fila : null;
}

function duracion(servicio, p) {
  const m = servicio && parseInt(servicio.minutos, 10);
  return m > 0 ? m : parseInt(p.bloque_min, 10) || 30;
}

// Primer día que se puede elegir al agendar: 72 horas hábiles a partir de ahora.
function primerDia(p, hoy, minuto) {
  let dm = parseInt(p.dias_minimos, 10); if (isNaN(dm)) dm = 3;
  return R.rgSumarDias_(hoy, Math.floor(R.rgInstanteMinimo_(hoy, minuto, dm * 24) / 1440));
}

// Días que se pueden elegir al agendar: desde 72 horas hábiles a partir de ahora.
export function fechasValidas(p, hoy, minuto) {
  const desde = primerDia(p, hoy, minuto);
  const abiertos = R.rgDiasAbiertos_(p), n = parseInt(p.dias_visibles, 10) || 14, out = [];
  for (let i = 0; i < n; i++) {
    const f = R.rgSumarDias_(desde, i);
    if (abiertos.includes(R.rgDow_(f)) && !R.rgFeriado_(p, f)) out.push({ iso: f, label: R.rgEtiqueta_(f) });
  }
  return out;
}

// Días de un site. Un site de días fijos (Parametros → fechas_<site_id>, p. ej. Vespucio Norte) ofrece SOLO esos días, con el mismo plazo mínimo
// y sin la ventana de dias_visibles; los demás usan los días de siempre.
export function fechasDeSite(p, siteId, hoy, minuto) {
  const fijas = R.rgFechasFijas_(p, siteId);
  if (!fijas) return fechasValidas(p, hoy, minuto);
  const desde = primerDia(p, hoy, minuto), abiertos = R.rgDiasAbiertos_(p);
  return fijas.filter(f => f >= desde && abiertos.includes(R.rgDow_(f)) && !R.rgFeriado_(p, f)).map(f => ({ iso: f, label: R.rgEtiqueta_(f) }));
}

function horasDelDia(filas, site, fecha, dur, p, taller, ahora) {
  const pd = R.rgPDia_(p, site.id, fecha);
  const bloques = R.rgBloques_(filas, site.id, fecha, pd, "", taller);
  const desde = R.rgDesdeMinuto_(fecha, ahora.hoy, ahora.minuto, p);
  const horas = R.rgHorasInicio_(pd).map(t => ({ hora: R.rgHM_(t), libre: t >= desde && R.rgLibre_(t, dur, bloques, pd) }));
  return { horas, diaLleno: bloques.some(x => x[0] === 0 && x[1] === 1440) };
}

// ---------- consultas ----------

export async function config(db, ahora) {
  const c = await configuracion(db);
  return {
    servicios: c.servicios.map(s => ({ id: s.id, nombre: s.nombre, descripcion: s.descripcion, incluye: String(s.incluye || "").split("|").map(x => x.trim()).filter(Boolean) })),
    // Un site de días fijos trae sus propios días (`fechas`); si ya no le queda ninguno, no se muestra.
    sites: c.sites.map(s => ({ id: s.id, nombre: s.nombre, direccion: R.rgDireccionSite_(s.id, c.todosLosSites), mapa: String(s.mapa || "").trim(), ...(R.rgFechasFijas_(c.p, s.id) ? { fechas: fechasDeSite(c.p, s.id, ahora.hoy, ahora.minuto) } : {}) }))
      .filter(s => !s.fechas || s.fechas.length),
    fechas: fechasValidas(c.p, ahora.hoy, ahora.minuto),
    diasMinimos: parseInt(c.p.dias_minimos, 10) || 3,
    emailObligatorio: true,
  };
}

const voucherObligatorio = p => String(p.voucher_obligatorio || "SI").toUpperCase() !== "NO";

export async function voucher(db, patente) {
  const pat = R.rgPatente_(patente);
  if (!R.rgPatenteValida_(pat)) return falla(MSG_PATENTE);
  const { p } = await configuracion(db);
  if (!voucherObligatorio(p)) { await registrarConsulta(db, pat, "con_voucher"); return { ok: true, registrada: true, yaAgendada: false }; }
  const v = await db.leer("ks_vouchers", `select=patente&patente=eq.${pat}`);
  if (!v.length) { await registrarConsulta(db, pat, "sin_voucher"); return { ok: true, registrada: false, mensaje: MSG_SIN_VOUCHER }; }
  const yaAgendada = !!R.rgCitaVigenteDePatente_(await citasDePatente(db, pat), pat);
  await registrarConsulta(db, pat, yaAgendada ? "ya_agendada" : "con_voucher");
  return { ok: true, registrada: true, yaAgendada };
}

// Intención de agendar: cada consulta de patente válida deja una fila (patente, resultado y hora) en ks_consultas. Si falla, el cliente no se entera.
async function registrarConsulta(db, patente, resultado) {
  try { await db.rpc("ks_registrar_consulta", { p_patente: patente, p_resultado: resultado }); }
  catch (e) { console.error("ks_registrar_consulta: " + (e && e.message)); }
}

export async function horas(db, { site: siteId, fecha, servicio: servicioId }, ahora) {
  const c = await configuracion(db);
  const serv = c.servicios.find(s => s.id === servicioId), site = c.sites.find(s => s.id === siteId);
  if (!serv || !site || !fechasDeSite(c.p, site.id, ahora.hoy, ahora.minuto).some(f => f.iso === fecha)) return { horas: [] };
  const taller = await tallerDe(db, site.nombre, c.p);
  if (!taller) return { horas: [], error: MSG_SIN_TALLER };
  return horasDelDia(await citasDelSite(db, site.id, fecha), site, fecha, duracion(serv, c.p), c.p, taller, ahora);
}

// Avance del service. No entrega nombre, teléfono, correo, número KS- ni el código de la encuesta.
export async function seguimiento(db, patente, ahora) {
  const a = await citaDe(db, patente);
  if (!a) return falla("No encontramos un agendamiento con esa patente. Revisa que esté bien escrita (por ejemplo BCDF12).");
  const { p, todosLosSites } = await configuracion(db);
  const est = a.estado, hoy = ahora.hoy;
  const dia = s => { const d = String(s || "").slice(0, 10); return /^\d{4}-\d{2}-\d{2}$/.test(d) ? R.rgEtiqueta_(d) : ""; };
  const motivo = R.rgPuedeReagendar_(a, p);
  const res = {
    ok: true, patente: a.patente, servicio: a.servicio, site: a.site, fecha: a.fecha, fechaTxt: R.rgEtiqueta_(a.fecha), hora: a.hora_inicio,
    direccion: R.rgDireccionSite_(a.site_id, todosLosSites),
    mapa: String((todosLosSites.find(s => String(s.id) === String(a.site_id)) || {}).mapa || "").trim(),   // qué buscar en el mapa (opcional)
    puedeCancelar: R.rgPuedeCancelar_(a) === "",
    puedeReagendar: motivo === "",
    reagendarMsg: motivo === "" ? "" : motivo + (est !== "CANCELADA" && p.telefono_contacto ? " Contáctanos al " + p.telefono_contacto + "." : ""),
  };
  if (a.fecha_original && a.fecha_original !== a.fecha) {
    res.reagendada = { de: R.rgEtiqueta_(a.fecha_original) + (a.hora_original ? " a las " + a.hora_original : ""), a: res.fechaTxt + " a las " + a.hora_inicio };
  }
  if (est === "CANCELADA") {
    return { ...res, cancelada: true, pasos: [], mensaje: "Este agendamiento fue cancelado. Si quieres una nueva hora, puedes agendarla otra vez." };
  }
  const repOk = !!a.repuestos_confirmados_en;
  res.repuestosConfirmados = repOk;
  const paso = R.rgPasoSeguimiento_(est, a.fecha, hoy, repOk);
  const cita = res.fechaTxt + " a las " + a.hora_inicio + " en " + a.site;
  const detalles = [
    "Agendado el " + dia(a.creado_en),
    a.ot_creada_en ? "Revisando repuestos desde el " + dia(a.ot_creada_en) : "Estamos revisando los repuestos de tu service",
    repOk ? "Los repuestos llegaron el " + dia(a.repuestos_confirmados_en) : "",
    est === "EN_TALLER" ? "Tu auto llegó al service" : "Tu cita: " + cita,
    est === "ENTREGADO" ? "Entregado el " + dia(a.checkout_en) : (est === "LISTO" ? "Tu auto está listo para retirar" : ""),
  ];
  res.paso = paso;
  res.pasos = ["Agendamiento", "Espera de repuesto", "Repuestos recibidos", "Día de la cita", "Service completado"].map((label, i) => {
    const n = i + 1;
    return { label, estado: (paso === 5 || n < paso) ? "hecho" : (n === paso ? "actual" : "pendiente"), detalle: n <= paso ? detalles[i] : "" };
  });
  res.mensaje = {
    1: "Recibimos tu agendamiento. Estamos revisando los repuestos que necesita tu service.",
    2: "Estamos esperando los repuestos de tu service. Si algo cambia, te contactaremos para elegir otra fecha.",
    3: "Ya llegaron los repuestos de tu service. Te esperamos el " + res.fechaTxt + " a las " + a.hora_inicio + " en " + a.site + ".",
    4: est === "EN_TALLER" ? "Tu auto ya está en el service. Te avisaremos apenas esté listo."
      : (a.fecha === hoy ? "Hoy es el día de tu cita: te esperamos en " + a.site + " a las " + a.hora_inicio + "."
        : "Tu cita era el " + res.fechaTxt + ". Si no pudiste asistir, contáctanos para reagendar."),
    5: est === "ENTREGADO" ? "Tu service fue completado y tu auto ya fue entregado. ¡Gracias por confiar en Kavak!" : "Tu service está completado. Puedes pasar a retirar tu auto.",
  }[paso];
  return res;
}

// Todo lo necesario para reagendar una cita, o { error }.
async function contextoReagendar(db, patente) {
  const a = await citaDe(db, patente);
  if (!a) return { error: MSG_SIN_CITA };
  const c = await configuracion(db), p = c.p;
  const motivo = R.rgPuedeReagendar_(a, p);
  if (motivo) return { error: motivo + (a.estado !== "CANCELADA" && p.telefono_contacto ? " Contáctanos al " + p.telefono_contacto + "." : "") };
  const taller = await tallerDe(db, a.site, p);
  if (!taller) return { error: MSG_SIN_TALLER };
  const eta = await copia(db, "eta", MINUTOS_ETA);
  if (!eta) return { error: MSG_SIN_ETA };
  const dur = duracion(c.todosLosServicios.find(s => s.id === a.servicio_id), p);
  return { a, p, taller, dur, etaDesde: R.rgEtaDesde_(a, eta, p.reagendar_dias_despues_eta) };
}

export async function reagendarOpciones(db, patente, ahora) {
  const c = await contextoReagendar(db, patente);
  if (c.error) return falla(c.error);
  const { a, p, taller, dur, etaDesde } = c;
  const filas = await citasDelSite(db, a.site_id, ahora.hoy);
  const o = R.rgOpciones_(a, dur, filas, p, ahora.hoy, ahora.minuto, taller, etaDesde);
  return {
    ok: true, actual: { fechaTxt: R.rgEtiqueta_(a.fecha), hora: a.hora_inicio }, fechas: o.fechas, horas: o.horas,
    etaTxt: etaDesde && etaDesde > a.fecha ? R.rgEtiqueta_(etaDesde) : "",
    reagendos: parseInt(a.reagendamientos, 10) || 0, maximo: parseInt(p.reagendar_max, 10) || 3,
  };
}

// ---------- operaciones del cliente ----------

export async function agendar(db, d, ahora) {
  const patente = R.rgPatente_(d.patente), nombre = String(d.nombre || "").trim(), email = String(d.email || "").trim();
  let tel = String(d.telefono || "").replace(/\D/g, "");
  if (tel.length === 11 && tel.startsWith("56")) tel = tel.slice(2);
  if (!R.rgPatenteValida_(patente)) return falla(MSG_PATENTE);
  if (nombre.length < 3 || nombre.length > 120) return falla("Escribe tu nombre.");
  if (tel.length !== 9) return falla("El teléfono debe tener 9 dígitos.");
  if (!email) return falla("Escribe tu correo para recibir el comprobante.");
  if (!emailValido(email) || email.length > 200) return falla("El correo no es válido.");

  const c = await configuracion(db);
  const serv = c.servicios.find(s => s.id === d.servicio), site = c.sites.find(s => s.id === d.site);
  if (!serv) return falla("Elige un servicio.");
  if (!site) return falla("Elige un site.");
  const fecha = String(d.fecha || ""), hora = String(d.hora || "");
  if (!fechasDeSite(c.p, site.id, ahora.hoy, ahora.minuto).some(f => f.iso === fecha)) return falla("Esa fecha no está disponible.");
  if (!/^\d{2}:\d{2}$/.test(hora)) return falla("Elige una hora.");
  const taller = await tallerDe(db, site.nombre, c.p);
  if (!taller) return falla(MSG_SIN_TALLER);
  const dur = duracion(serv, c.p);
  const dia = horasDelDia(await citasDelSite(db, site.id, fecha), site, fecha, dur, c.p, taller, ahora);
  if (!dia.horas.some(h => h.hora === hora && h.libre)) {
    return falla(dia.diaLleno ? "Ese día ya no tiene horas disponibles en este site. Elige otro día." : "Esa hora ya no está disponible. Elige otra.", { refrescar: true });
  }
  const r = await db.rpc("ks_agendar", {
    p_patente: patente, p_servicio_id: serv.id, p_servicio: serv.nombre, p_site_id: site.id, p_site: site.nombre, p_fecha: fecha,
    p_hora_inicio: hora, p_hora_fin: R.rgHM_(R.rgMin_(hora) + dur), p_nombre: nombre, p_telefono: "+56" + tel, p_email: email,
  });
  if (!r.ok) {
    return falla(r.error, r.motivo === "sin_voucher" ? { sinVoucher: true } : r.motivo === "ya_agendada" ? { yaAgendada: true }
      : (r.motivo === "dia_lleno" || r.motivo === "hora_ocupada") ? { refrescar: true } : {});
  }
  return { ok: true, patente, siteId: site.id, servicio: serv.nombre, site: site.nombre, fecha, fechaTxt: R.rgEtiqueta_(fecha), hora };
}

export async function reagendar(db, { patente, fecha, hora }, ahora) {
  const c = await contextoReagendar(db, patente);
  if (c.error) return falla(c.error);
  const { a, p, taller, dur, etaDesde } = c;
  const filas = await citasDelSite(db, a.site_id, ahora.hoy);
  const error = R.rgValidarSlot_(a, String(fecha || ""), String(hora || ""), dur, filas, p, ahora.hoy, ahora.minuto, taller, etaDesde);
  if (error) return falla(error, { refrescar: true });
  const r = await db.rpc("ks_reagendar", { p_codigo: a.codigo, p_fecha: fecha, p_hora_inicio: hora, p_hora_fin: R.rgHM_(R.rgMin_(hora) + dur), p_actor: "cliente", p_es_cliente: true });
  if (!r.ok) return falla(r.error, r.motivo === "dia_lleno" || r.motivo === "hora_ocupada" ? { refrescar: true } : {});
  return { ok: true, fechaTxt: R.rgEtiqueta_(fecha), hora, correo: emailValido(a.email || "") };
}

export async function cancelar(db, { patente }) {
  const a = await citaDe(db, patente);
  if (!a) return falla(MSG_SIN_CITA);
  const r = await db.rpc("ks_cancelar", { p_codigo: a.codigo });
  return r.ok ? { ok: true, correo: emailValido(a.email || "") } : falla(r.error);
}

export async function ayuda(db, { patente, mensaje }) {
  const a = await citaDe(db, patente);
  if (!a) return falla(MSG_SIN_CITA);
  const r = await db.rpc("ks_pedir_ayuda", { p_codigo: a.codigo, p_mensaje: R.rgLimpiarMensajeAyuda_(mensaje) });
  return r.ok ? { ok: true, repetido: !!r.repetido, limite: !!r.limite } : falla(r.error);
}

// ---------- encuesta (entra con el código secreto del enlace del correo) ----------

const PREVIA = "previa";   // vista de ejemplo: no lee ni guarda nada
const tokenValido = t => /^[a-f0-9]{32}$/.test(t);

export async function encuestaContexto(db, token) {
  const t = String(token || ""), opciones = { motivos: OPC_MOTIVO, detalles: OPC_DETALLE, sites: OPC_SITE };
  if (t === PREVIA) return { estado: "OK", previa: true, patente: "BCDF11", servicio: "Cambio de aceite", site: "Kavak Shiappaccasse", ...opciones };
  if (!tokenValido(t)) return { estado: "INVALIDO" };
  const r = await db.rpc("ks_encuesta_contexto", { p_token: t });
  return r.estado === "OK" ? { ...r, ...opciones } : r;
}

export async function encuestaGuardar(db, d) {
  const estrellas = parseInt(d.estrellas, 10), asesor = parseInt(d.asesor, 10), mi = OPC_MOTIVO.indexOf(d.motivo);
  if (!(estrellas >= 1 && estrellas <= 5)) return falla("Indica tu nivel de satisfacción con el servicio.");
  if (mi < 0) return falla("Selecciona el principal motivo de tu calificación.");
  if (!OPC_DETALLE[mi].includes(d.detalle)) return falla("Selecciona el detalle de ese motivo.");
  if (!(asesor >= 1 && asesor <= 5)) return falla("Indica qué tan satisfecho estás con la atención del asesor.");
  const otro = d.porSite === OPC_SITE[OPC_SITE.length - 1], siteOtro = otro ? String(d.siteOtro || "").trim().slice(0, 300) : "";
  if (!OPC_SITE.includes(d.porSite)) return falla("Cuéntanos por qué escogiste este site.");
  if (otro && !siteOtro) return falla("Escribe por qué escogiste este site.");
  const t = String(d.t || "");
  if (t === PREVIA) return { ok: true, previa: true };
  if (!tokenValido(t)) return falla("Esta encuesta ya no está disponible.", { estado: "INVALIDO" });
  const r = await db.rpc("ks_guardar_encuesta", { p_token: t, p_estrellas: estrellas, p_motivo: d.motivo, p_detalle: d.detalle, p_asesor: asesor, p_comentario: String(d.comentario || "").slice(0, 1000), p_site_motivo: d.porSite, p_site_otro: siteOtro || null });
  if (r.ok) return { ok: true };
  return falla(r.error, r.motivo === "ya_respondida" || r.motivo === "no_disponible" ? { estado: r.motivo === "ya_respondida" ? "YA_RESPONDIDA" : "NO_DISPONIBLE" } : {});
}
