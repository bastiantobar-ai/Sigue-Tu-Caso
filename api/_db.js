// Acceso a Supabase desde el servidor (Vercel). La clave privada vive SOLO en variables de entorno SIN el prefijo VITE_,
// así nunca llega al navegador. Los archivos que empiezan con "_" no se publican como rutas.

export function crearDb(env) {
  const url = String(env.SUPABASE_URL || "").trim().replace(/\/rest\/v1\/?$/, "").replace(/\/+$/, "");
  const clave = String(env.SUPABASE_SERVICE_ROLE_KEY || "").trim();
  if (!url || !clave) throw new Error("Faltan SUPABASE_URL o SUPABASE_SERVICE_ROLE_KEY en las variables de entorno.");

  async function pedir(metodo, ruta, cuerpo) {
    const cabeceras = { apikey: clave, Authorization: "Bearer " + clave };
    if (cuerpo !== undefined) cabeceras["Content-Type"] = "application/json";
    const r = await fetch(url + "/rest/v1/" + ruta, { method: metodo, headers: cabeceras, body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo) });
    const texto = await r.text();
    // El detalle de la consulta (que puede traer la patente) no se incluye en el error.
    if (!r.ok) throw new Error("Supabase " + r.status + " en " + ruta.split("?")[0] + ": " + texto.slice(0, 200));
    return texto ? JSON.parse(texto) : null;
  }

  return {
    leer: (tabla, consulta) => pedir("GET", tabla + "?" + consulta),
    rpc: (funcion, argumentos) => pedir("POST", "rpc/" + funcion, argumentos),
  };
}
