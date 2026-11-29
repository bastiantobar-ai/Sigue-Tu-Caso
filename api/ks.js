// /api/ks — única puerta de Sigue tu caso hacia Kavak Service.
//   GET  /api/ks?api=config | voucher | horas | seguimiento | reagendar_opciones | encuesta
//   POST /api/ks  (JSON como texto) { api: 'agendar' | 'reagendar' | 'cancelar' | 'ayuda' | 'encuesta', ... }
// Solo operaciones fijas, con límite de intentos. No lleva clave del cliente: el cliente se identifica con su patente (encuesta: código del enlace).
import { crearDb } from "./_db.js";
import * as S from "./_service.js";

// [máximo, ventana en segundos] por persona (dirección IP, guardada solo como huella)
export const LIMITES = {
  general: [300, 600],
  voucher: [30, 600],
  seguimiento: [80, 600],            // la pantalla se actualiza sola cada minuto
  reagendar_opciones: [30, 600],
  encuesta: [30, 600],
  escribir: [12, 600],
};

async function huella(texto) {
  const b = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode("ks|" + texto));
  return Array.from(new Uint8Array(b)).slice(0, 12).map(x => x.toString(16).padStart(2, "0")).join("");
}

function ipDe(req) {
  const h = req.headers || {};
  return String(h["x-real-ip"] || String(h["x-forwarded-for"] || "").split(",")[0] || "sin-ip").trim();
}

async function permitido(db, quien, grupo) {
  const [max, segundos] = LIMITES[grupo];
  return db.rpc("ks_permitir", { p_clave: grupo + ":" + quien, p_max: max, p_segundos: segundos });
}

const CONSULTAS = {
  config: (db, p, ahora) => S.config(db, ahora),
  voucher: (db, p) => S.voucher(db, String(p.patente || "")),
  horas: (db, p, ahora) => S.horas(db, { site: String(p.site || ""), fecha: String(p.fecha || ""), servicio: String(p.servicio || "") }, ahora),
  seguimiento: (db, p, ahora) => S.seguimiento(db, String(p.patente || ""), ahora),
  reagendar_opciones: (db, p, ahora) => S.reagendarOpciones(db, String(p.patente || ""), ahora),
  encuesta: (db, p) => S.encuestaContexto(db, String(p.t || "")),
};
const OPERACIONES = {
  agendar: (db, d, ahora) => S.agendar(db, d, ahora),
  reagendar: (db, d, ahora) => S.reagendar(db, d, ahora),
  cancelar: (db, d) => S.cancelar(db, d),
  ayuda: (db, d) => S.ayuda(db, d),
  encuesta: (db, d) => S.encuestaGuardar(db, d),
};

export function crearHandler(env, reloj = () => new Date()) {
  return async function handler(req, res) {
    res.setHeader("Cache-Control", "no-store");
    const responder = (codigo, cuerpo) => res.status(codigo).json(cuerpo);
    const esPost = req.method === "POST";
    if (!esPost && req.method !== "GET") return responder(405, { ok: false, error: "Método no permitido." });
    let datos;
    try {
      if (esPost) {
        const crudo = typeof req.body === "string" ? req.body : JSON.stringify(req.body || {});
        if (crudo.length > 5000) return responder(413, { ok: false, error: "La solicitud es demasiado grande." });
        datos = JSON.parse(crudo);
      } else datos = req.query || {};
    } catch (e) { return responder(400, { ok: false, error: "Solicitud no válida." }); }
    const nombre = String((datos && datos.api) || ""), tabla = esPost ? OPERACIONES : CONSULTAS;
    if (!Object.prototype.hasOwnProperty.call(tabla, nombre)) return responder(400, { ok: false, error: "Solicitud no válida." });
    try {
      const db = crearDb(env), quien = await huella(ipDe(req));
      const grupo = esPost ? "escribir" : (LIMITES[nombre] ? nombre : "general");
      if (!(await permitido(db, quien, grupo)) || (grupo !== "general" && !(await permitido(db, quien, "general")))) {
        return responder(429, { ok: false, error: "Hiciste muchos intentos seguidos. Espera unos minutos y vuelve a probar." });
      }
      return responder(200, await tabla[nombre](db, datos, S.ahoraChile(reloj())));
    } catch (e) {
      console.error("api/ks " + nombre + ": " + (e && e.message));
      return responder(200, { ok: false, error: "No se pudo completar la operación. Intenta de nuevo en unos minutos." });
    }
  };
}

export default crearHandler(typeof process !== "undefined" ? process.env : {});
