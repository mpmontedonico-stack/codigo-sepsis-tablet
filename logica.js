/* Código Sepsis · lógica para la versión tablet (sin servidor).
 *
 * Copia fiel, función por función, de plugin/skills/protocolo-sepsis/sepsis_logica.py y de las funciones de
 * app/servidor.py que preparan y guardan los datos. No cambia ningún criterio: si cambia el Python, hay que
 * cambiar esto también y volver a correr tests/tablet_comparar.py (compara ambos con miles de casos ficticios).
 * Las horas se manejan sin zona horaria, igual que el Python (fecha y hora "de pared").
 * La herramienta alerta y sugiere; la decisión clínica es de la médica.
 */
(function (global) {
  "use strict";

  // ---------- Utilidades que imitan a Python ----------
  class ErrorValor extends Error {}   // = ValueError
  class ErrorCerrado extends Error {} // = Cerrado

  function pad(n) { return String(n).padStart(2, "0"); }
  // Hora "de pared" como milisegundos UTC (sin cambios de horario de verano, igual que datetime sin zona).
  function hora(texto) {
    if (!texto) return null;
    const m = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})$/.exec(texto);
    if (!m) throw new ErrorValor("Hora mal formada.");
    return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]);
  }
  function fmt(ms) { const d = new Date(ms); return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`; }
  function hm(ms) { const d = new Date(ms); return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`; }
  function dmyhm(ms) { const d = new Date(ms); return `${pad(d.getUTCDate())}-${pad(d.getUTCMonth() + 1)}-${d.getUTCFullYear()} ${hm(ms)}`; }
  // Reloj de la tablet como hora de pared (con segundos, como datetime.now()).
  function ahoraPared() {
    const d = new Date();
    return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes(), d.getSeconds(), d.getMilliseconds());
  }
  function minutos(desde, hasta) { return Math.floor((hasta - desde) / 60000); } // int(total_seconds() // 60)
  function redondear(x) { // round() de Python: al par en los empates.
    const f = Math.floor(x), d = x - f;
    if (d > 0.5) return f + 1;
    if (d < 0.5) return f;
    return f % 2 === 0 ? f : f + 1;
  }
  function g(v) { // f"{v:g}"
    if (!isFinite(v)) return String(v).toLowerCase();
    if (v === 0) return "0";
    const e = Math.floor(Math.log10(Math.abs(v)));
    if (e < -4 || e >= 6) {
      let [man, ex] = v.toExponential(5).split("e");
      man = man.includes(".") ? man.replace(/0+$/, "").replace(/\.$/, "") : man;
      const n = parseInt(ex, 10);
      return `${man}e${n < 0 ? "-" : "+"}${pad(Math.abs(n))}`;
    }
    let s = v.toFixed(Math.max(0, 5 - e));
    if (s.includes(".")) s = s.replace(/0+$/, "").replace(/\.$/, "");
    return s;
  }
  function num(v) { return g(v).replace(".", ","); }
  function esNumero(v) { return typeof v === "number"; }
  // Verdad de Python para registros: un objeto vacío {} cuenta como falso.
  // Verdad de Python para números: NaN cuenta como verdadero (en JavaScript es falso).
  function pv(v) { return typeof v === "number" ? v !== 0 : !!v; }
  function vd(x) { return !!x && (typeof x !== "object" || Object.keys(x).length > 0); }

  // ---------- sepsis_logica.py ----------
  const FORMATO_HORA = "%Y-%m-%d %H:%M";
  const RANGOS = { fr: [0, 80], spo2: [30, 100], pas: [40, 300], pam: [20, 250], fc: [20, 300], temp: [25, 45] };
  const EDAD = [15, 120];
  const CONCIENCIA = { A: "Alerta", C: "Confusión nueva", V: "Responde a la voz", P: "Responde al dolor", U: "No responde" };
  const SIGNOS_REQUERIDOS = ["fr", "spo2", "escala_spo2", "oxigeno", "pas", "pam", "fc", "conciencia", "temp"];
  const PLAZO_LACTATO = 30, PLAZO_ATB = 60, PLAZO_VOLUMEN = 180, LACTATO_ALERTA = 120, LACTATO_MAXIMO = 240;
  const ORDEN_ALERTAS = ["FALTAN_DATOS", "VALOR_IMPOSIBLE", "NEWS2_ALTO_SIN_INFECCION", "VIGILAR_NEWS2",
    "RED_SEGURIDAD_ATB_3H", "HEMOCULTIVO_POST_ATB", "REPETIR_LACTATO", "CONTROL_LACTATO", "ADVERTENCIA_IMC",
    "VOLUMEN_30ML_KG", "META_PAM_65", "META_PAM_60_65", "VASOPRESINA", "CONSIDERAR_HIDROCORTISONA"];

  // NEWS2 (CS p. 7)
  const puntos_fr = v => v <= 8 ? 3 : v <= 11 ? 1 : v <= 20 ? 0 : v <= 24 ? 2 : 3;
  function puntos_spo2(v, escala, oxigeno) {
    if (escala === 1) return v <= 91 ? 3 : v <= 93 ? 2 : v <= 95 ? 1 : 0;
    if (v <= 83) return 3;
    if (v <= 85) return 2;
    if (v <= 87) return 1;
    if (v <= 92 || !oxigeno) return 0;
    return v <= 94 ? 1 : v <= 96 ? 2 : 3;
  }
  const puntos_oxigeno = o => o ? 2 : 0;
  const puntos_pas = v => v <= 90 ? 3 : v <= 100 ? 2 : v <= 110 ? 1 : v <= 219 ? 0 : 3;
  const puntos_fc = v => v <= 40 ? 3 : v <= 50 ? 1 : v <= 90 ? 0 : v <= 110 ? 1 : v <= 130 ? 2 : 3;
  const puntos_conciencia = c => c === "A" ? 0 : 3;
  const puntos_temp = v => v <= 35.0 ? 3 : v <= 36.0 ? 1 : v <= 38.0 ? 0 : v <= 39.0 ? 1 : 2;
  const SIN_DATO = "sin dato";
  const nulo = v => v === null || v === undefined;

  function news2_detalle(s) {
    const fila = (nombre, campos, valor, puntos) => campos.some(c => nulo(s[c])) ? [nombre, SIN_DATO, null] : [nombre, valor(), puntos()];
    const escala = nulo(s.escala_spo2) ? null : s.escala_spo2;
    const spo2_campos = ["spo2", "escala_spo2"].concat(escala === 2 ? ["oxigeno"] : []);
    return [fila("Frecuencia respiratoria", ["fr"], () => `${s.fr} rpm`, () => puntos_fr(s.fr)),
      fila(escala ? `SpO2 (escala ${escala})` : "SpO2", spo2_campos, () => `${s.spo2} %`, () => puntos_spo2(s.spo2, escala, s.oxigeno)),
      fila("Aire u oxígeno", ["oxigeno"], () => s.oxigeno ? "Oxígeno" : "Aire", () => puntos_oxigeno(s.oxigeno)),
      fila("PA sistólica", ["pas"], () => `${s.pas} mmHg`, () => puntos_pas(s.pas)),
      fila("Frecuencia cardíaca", ["fc"], () => `${s.fc} lpm`, () => puntos_fc(s.fc)),
      fila("Conciencia", ["conciencia"], () => CONCIENCIA[s.conciencia], () => puntos_conciencia(s.conciencia)),
      fila("Temperatura", ["temp"], () => `${num(s.temp)} °C`, () => puntos_temp(s.temp))];
  }
  function news2(s) {
    const p = news2_detalle(s).map(f => f[2]).filter(x => x !== null);
    return [p.reduce((a, b) => a + b, 0), p.length ? Math.max(...p) : 0];
  }
  function banda_news2(total, maximo) {
    if (total >= 7) return "Alto";
    if (total >= 5) return "Medio";
    return maximo === 3 ? "Bajo-medio" : "Bajo";
  }
  function activacion(infeccion, total, maximo) {
    if (!infeccion) return "NO";
    if (total >= 7) return "EMERGENCIA";
    return total >= 5 || maximo === 3 ? "SI" : "NO";
  }

  // SOFA (Sepsis-3 Tabla 1)
  function sofa_respiratorio(pf, soporte) {
    if (pf < 100 && soporte) return 4;
    if (pf < 200 && soporte) return 3;
    return pf < 300 ? 2 : pf < 400 ? 1 : 0;
  }
  const sofa_plaquetas = v => v < 20 ? 4 : v < 50 ? 3 : v < 100 ? 2 : v < 150 ? 1 : 0;
  const sofa_bilirrubina = v => v >= 12.0 ? 4 : v >= 6.0 ? 3 : v >= 2.0 ? 2 : v >= 1.2 ? 1 : 0;
  function sofa_cardiovascular(pam, noradrenalina) {
    if (pv(noradrenalina)) return noradrenalina > 0.1 ? 4 : 3;
    return pam < 70 ? 1 : 0;
  }
  const sofa_glasgow = v => v < 6 ? 4 : v <= 9 ? 3 : v <= 12 ? 2 : v <= 14 ? 1 : 0;
  function sofa_renal(creatinina, diuresis) {
    let p = creatinina >= 5.0 ? 4 : creatinina >= 3.5 ? 3 : creatinina >= 2.0 ? 2 : creatinina >= 1.2 ? 1 : 0;
    if (!nulo(diuresis)) p = Math.max(p, diuresis < 200 ? 4 : diuresis < 500 ? 3 : 0);
    return p;
  }
  function sofa_detalle(lab, pam, noradrenalina) {
    const pf = lab.pao2 / lab.fio2;
    let renal = `Creatinina ${num(lab.creatinina)} mg/dL`;
    if (!nulo(lab.diuresis_ml_dia)) renal += ` · diuresis ${lab.diuresis_ml_dia} mL/día`;
    return [["Respiratorio", `PaO2/FiO2 ${redondear(pf)}` + (lab.soporte_respiratorio ? " con soporte" : ""), sofa_respiratorio(pf, lab.soporte_respiratorio)],
      ["Coagulación", `Plaquetas ${lab.plaquetas} x10³/µL`, sofa_plaquetas(lab.plaquetas)],
      ["Hígado", `Bilirrubina ${num(lab.bilirrubina)} mg/dL`, sofa_bilirrubina(lab.bilirrubina)],
      ["Cardiovascular", pv(noradrenalina) ? `Noradrenalina ${num(noradrenalina)} µg/kg/min` : `PAM ${pam} mmHg`, sofa_cardiovascular(pam, noradrenalina)],
      ["Sistema nervioso", `Glasgow ${lab.glasgow}`, sofa_glasgow(lab.glasgow)],
      ["Renal", renal, sofa_renal(lab.creatinina, lab.diuresis_ml_dia)]];
  }
  const sofa = (lab, pam, na) => sofa_detalle(lab, pam, na).reduce((a, f) => a + f[2], 0);

  // Reloj (D21)
  function semaforo(quedan, plazo) { const f = quedan / plazo; return f > 0.5 ? "🟢" : f >= 0.25 ? "🟡" : "🔴"; }
  const pendiente = (quedan, plazo) => quedan > 0 ? `Quedan ${quedan} min ${semaforo(quedan, plazo)}` : `Vencido hace ${-quedan} min ⛔`;
  function plazo_simple(hecho, t0, ahora, plazo) {
    if (hecho !== null) {
      const demora = minutos(t0, hecho);
      return demora <= plazo ? "Cumplido" : `Fuera de plazo (${demora} min)`;
    }
    return pendiente(plazo - minutos(t0, ahora), plazo);
  }

  // Validación (K2)
  function validar(caso) {
    const p = caso.paciente, s = caso.signos;
    let faltan = SIGNOS_REQUERIDOS.filter(c => nulo(s[c]));
    faltan = faltan.concat(["edad", "sospecha_infeccion"].filter(c => nulo(p[c])));
    const invalidos = Object.entries(RANGOS).filter(([c, [lo, hi]]) => !nulo(s[c]) && !(lo <= s[c] && s[c] <= hi)).map(([c]) => c);
    if (!nulo(s.conciencia) && !["A", "C", "V", "P", "U"].includes(s.conciencia)) invalidos.push("conciencia");
    if (!nulo(s.escala_spo2) && s.escala_spo2 !== 1 && s.escala_spo2 !== 2) invalidos.push("escala_spo2");
    if (!nulo(p.edad) && !(EDAD[0] <= p.edad && p.edad <= EDAD[1])) invalidos.push("edad");
    return [faltan.slice().sort(), invalidos.slice().sort()];
  }
  function vacio(activa, alerta, extra) {
    return Object.assign({ news2: null, news2_parcial: null, banda: null, activa, sofa: null, delta_sofa: null, confirma_sepsis: null,
      cuadro: activa, volumen_sugerido_ml: null, velocidad_sugerida_ml_h: null, reloj: {}, alertas: [alerta] }, extra);
  }
  const basal_sofa = p => nulo(p.sofa_basal) ? "0 asumido" : String(p.sofa_basal);

  function evaluar(caso) {
    const [faltan, invalidos] = validar(caso);
    if (invalidos.length) return vacio("DATOS INVALIDOS", "VALOR_IMPOSIBLE", { invalidos, faltan });
    const p = caso.paciente, s = caso.signos, h = caso.horas;
    const [total, maximo] = news2(s);
    const parcial = faltan.some(c => SIGNOS_REQUERIDOS.includes(c));
    const activa = nulo(p.sospecha_infeccion) ? null : activacion(p.sospecha_infeccion, total, maximo);
    if (activa === null || (activa === "NO" && parcial))
      return vacio("FALTAN DATOS", "FALTAN_DATOS", { faltan, news2: total, news2_parcial: parcial, banda: banda_news2(total, maximo) });
    const na = vd(h.noradrenalina) ? h.noradrenalina : null;
    const dosis_na = na ? na.dosis_mcg_kg_min : null;

    let puntaje_sofa = null, delta = null, confirma = null;
    if (vd(caso.sofa_lab) && (!nulo(s.pam) || pv(dosis_na))) {
      puntaje_sofa = sofa(caso.sofa_lab, s.pam, dosis_na);
      delta = puntaje_sofa - (pv(p.sofa_basal) ? p.sofa_basal : 0);
      confirma = delta >= 2;
    }
    const r = { news2: total, news2_parcial: parcial, banda: banda_news2(total, maximo), activa, sofa: puntaje_sofa,
      delta_sofa: delta, confirma_sepsis: confirma, volumen_sugerido_ml: null, velocidad_sugerida_ml_h: null, reloj: {}, alertas: [], faltan };

    if (activa === "NO") {
      r.cuadro = p.sospecha_infeccion ? "SIN ACTIVACION" : "NO CORRESPONDE";
      r.alertas = [!p.sospecha_infeccion && total >= 7 ? "NEWS2_ALTO_SIN_INFECCION" : "VIGILAR_NEWS2"];
      return r;
    }
    const alertas = new Set(faltan.length ? ["FALTAN_DATOS"] : []);
    const lactato = vd(h.lactato) ? h.lactato : null;
    const lactato_elevado = !!lactato && lactato.valor > 2;
    const hipoperfusion = (!nulo(s.pam) && s.pam < 65) || (!nulo(s.pas) && s.pas < 90) || lactato_elevado;
    const imc = pv(p.peso_kg) && pv(p.talla_cm) ? p.peso_kg / Math.pow(p.talla_cm / 100, 2) : null;
    const meta_ml = pv(p.peso_kg) && (imc === null || imc <= 30) ? redondear(30 * p.peso_kg) : null;
    const cristaloide = vd(h.cristaloide) ? h.cristaloide : null;
    const ml = cristaloide ? cristaloide.ml : 0;
    const volumen_adecuado = meta_ml !== null && ml >= meta_ml;
    // D52 (decisión de la médica, 2026-12-19): meta 30 mL/kg en 3 h para todo código activado.
    r.volumen_sugerido_ml = meta_ml;
    r.velocidad_sugerida_ml_h = meta_ml !== null ? redondear(meta_ml / 3) : null;

    if (na && lactato_elevado && volumen_adecuado) r.cuadro = "SHOCK SEPTICO";
    else if (hipoperfusion) r.cuadro = "HIPOPERFUSION";
    else if (confirma) r.cuadro = "SEPSIS";
    else r.cuadro = "SOSPECHA DE SEPSIS";

    const t0 = hora(h.t0), ahora = hora(h.ahora);
    if (t0 !== null) {
      const atb = hora(h.antibiotico), hc = hora(h.hemocultivos);
      const reloj = { lactato: plazo_simple(lactato ? hora(lactato.hora) : null, t0, ahora, PLAZO_LACTATO) };
      if (hc !== null) reloj.hemocultivos = atb !== null && hc > atb ? "Después del antibiótico ⚠️" : "Cumplido";
      else reloj.hemocultivos = atb !== null ? "Sin hemocultivos antes del antibiótico ⚠️" : "Pendiente (antes del antibiótico)";
      if (reloj.hemocultivos.endsWith("⚠️")) alertas.add("HEMOCULTIVO_POST_ATB");

      reloj.antibiotico = plazo_simple(atb, t0, ahora, PLAZO_ATB);
      if (atb === null && minutos(t0, ahora) > PLAZO_ATB) alertas.add("RED_SEGURIDAD_ATB_3H");

      const quedan_vol = PLAZO_VOLUMEN - minutos(t0, ahora);
      if (meta_ml === null && !pv(p.peso_kg)) {
        reloj.volumen = "Falta el peso · " + pendiente(quedan_vol, PLAZO_VOLUMEN).toLowerCase();
        alertas.add("VOLUMEN_30ML_KG");
      } else if (meta_ml === null) {
        reloj.volumen = "Falta el peso a usar (IMC > 30) · " + pendiente(quedan_vol, PLAZO_VOLUMEN).toLowerCase();
        alertas.add("ADVERTENCIA_IMC"); alertas.add("VOLUMEN_30ML_KG");
      } else if (volumen_adecuado) {
        const demora = minutos(t0, hora(cristaloide.hora_ml));
        reloj.volumen = demora <= PLAZO_VOLUMEN ? "Cumplido" : `Fuera de plazo (${demora} min)`;
      } else {
        reloj.volumen = `Faltan ${meta_ml - ml} mL · ` + pendiente(quedan_vol, PLAZO_VOLUMEN).toLowerCase();
        alertas.add("VOLUMEN_30ML_KG");
      }

      if (!lactato) reloj.lactato_control = "Pendiente (tras el lactato inicial)";
      else {
        const h1 = hora(lactato.hora), control = vd(h.lactato_control) ? h.lactato_control : null;
        if (control) {
          const demora = minutos(h1, hora(control.hora));
          reloj.lactato_control = demora <= LACTATO_MAXIMO ? "Cumplido" : `Fuera de plazo (${demora} min)`;
        } else {
          const alerta = h1 + LACTATO_ALERTA * 60000, maximo_h = h1 + LACTATO_MAXIMO * 60000;
          if (ahora < alerta) reloj.lactato_control = `Programado ${hm(alerta)} (máx. ${hm(maximo_h)})`;
          else if (ahora <= maximo_h) { reloj.lactato_control = `Repetir ya (máx. ${hm(maximo_h)}) 🔴`; alertas.add(lactato_elevado ? "REPETIR_LACTATO" : "CONTROL_LACTATO"); }
          else { reloj.lactato_control = `Vencido hace ${minutos(maximo_h, ahora)} min ⛔`; alertas.add(lactato_elevado ? "REPETIR_LACTATO" : "CONTROL_LACTATO"); }
        }
      }
      r.reloj = reloj;
    }
    if (na) {
      alertas.add((pv(p.edad) ? p.edad : 0) >= 65 ? "META_PAM_60_65" : "META_PAM_65");
      if (dosis_na > 0.25) alertas.add("VASOPRESINA");
      if (na.en_aumento) alertas.add("CONSIDERAR_HIDROCORTISONA");
    }
    r.alertas = ORDEN_ALERTAS.filter(a => alertas.has(a));
    return r;
  }

  // Texto para pegar en la ficha (D31)
  const INICIALES = /^(?:[A-ZÁÉÍÓÚÑ]\.){1,5}$/;
  const RUT_PARCIAL = /^\d{2}(?:…|\.\.\.)[0-9K]{2}$/i;
  const ETIQUETAS = { fr: "FR", spo2: "SpO2", escala_spo2: "escala de SpO2", oxigeno: "aire u oxígeno", pas: "PAS",
    pam: "PAM", fc: "FC", conciencia: "conciencia", temp: "temperatura", edad: "edad", sospecha_infeccion: "sospecha de infección" };
  const BANDAS = { "Bajo": "riesgo bajo", "Bajo-medio": "riesgo bajo-medio", "Medio": "riesgo medio", "Alto": "riesgo alto" };
  const CUADROS = { "SOSPECHA DE SEPSIS": "sospecha de sepsis", "SEPSIS": "sepsis confirmada (SOFA)",
    "HIPOPERFUSION": "hipoperfusión inducida por sepsis", "SHOCK SEPTICO": "SHOCK SÉPTICO" };
  const CIERRE = "Herramienta de apoyo; la decisión clínica es de la médica tratante.";
  const etiqueta = c => Object.prototype.hasOwnProperty.call(ETIQUETAS, c) ? ETIQUETAS[c] : c;

  function identificacion(p) {
    const iniciales = p.iniciales || "", rut = p.rut_parcial || "";
    if (!INICIALES.test(iniciales)) throw new ErrorValor("Las iniciales deben ir como 'J.P.R.' (nunca el nombre completo).");
    if (!RUT_PARCIAL.test(rut)) throw new ErrorValor("El RUT debe ser parcial: 2 primeros y 2 últimos dígitos, como '12…45' (nunca el RUT completo).");
    return `${iniciales} · RUT ${rut}`;
  }
  function sin_emojis(texto) {
    for (const [e, pal] of [["🟢", "(verde)"], ["🟡", "(amarillo)"], ["🔴", "(rojo)"], [" ⛔", ""], [" ⚠️", " (ALERTA)"]]) texto = texto.split(e).join(pal);
    return texto.split("Vencido").join("VENCIDO").split("vencido").join("VENCIDO");
  }
  function textos_alertas(caso, r) {
    const h = caso.horas, t0 = hora(h.t0);
    const limite_atb = t0 !== null ? hm(t0 + 180 * 60000) : "3 h desde T0";
    const volumen = pv(r.volumen_sugerido_ml) ? ` (${r.volumen_sugerido_ml} mL)` : "";
    const faltan = (r.faltan || []).map(etiqueta).join(", ");
    return {
      FALTAN_DATOS: `Faltan datos: ${faltan}.` + (r.news2_parcial ? " NEWS2 parcial: puede ser mayor; completar y reevaluar." : " Completar."),
      NEWS2_ALTO_SIN_INFECCION: "NEWS2 alto sin sospecha de infección: respuesta de emergencia por otra causa (Código Sepsis p. 6).",
      VIGILAR_NEWS2: "Sin criterio de activación: repetir NEWS2 seriado (Código Sepsis p. 6 y 11).",
      RED_SEGURIDAD_ATB_3H: `Antibiótico fuera de la 1ª hora: administrar de inmediato; obligatorio antes de las ${limite_atb} si se confirma sepsis (Código Sepsis p. 12).`,
      HEMOCULTIVO_POST_ATB: "Hemocultivos no tomados antes del antibiótico (Código Sepsis p. 10).",
      REPETIR_LACTATO: "Repetir lactato: el inicial fue > 2 mmol/L (Código Sepsis p. 10-11).",
      CONTROL_LACTATO: "Lactato de control a las 2 h del inicial, máximo 4 h (decisión local D52; el protocolo lo exige solo si el inicial es > 2).",
      ADVERTENCIA_IMC: "IMC > 30: indicar el peso ajustado o ideal para calcular 30 mL/kg (Consenso 2026, Rec 10).",
      VOLUMEN_30ML_KG: `Completar cristaloide balanceado 30 mL/kg${volumen} en 3 h desde T0, guiado por respuesta; precaución en IC, ERC, SDRA, quirúrgico y adulto mayor (Código Sepsis p. 12 y 14).`,
      META_PAM_65: "Meta PAM ≥ 65 mmHg (Código Sepsis p. 13).",
      META_PAM_60_65: "Meta PAM 60-65 mmHg en ≥ 65 años (Código Sepsis p. 12-13).",
      VASOPRESINA: "Noradrenalina > 0,25 µg/kg/min: considerar agregar vasopresina (Código Sepsis p. 34).",
      CONSIDERAR_HIDROCORTISONA: "Shock con noradrenalina en aumento: considerar hidrocortisona IV (Código Sepsis p. 15-16).",
    };
  }
  function lineas_paquete(caso, r) {
    const reloj = {};
    for (const [k, v] of Object.entries(r.reloj)) reloj[k] = v.slice(0, 1).toLowerCase() + v.slice(1);
    const lactato = vd(caso.horas.lactato) ? caso.horas.lactato : null;
    const partes = lactato ? [`lactato ${num(lactato.valor)} mmol/L a las ${hm(hora(lactato.hora))}: ${reloj.lactato}`] : [`lactato: ${reloj.lactato}`];
    const cri = vd(caso.horas.cristaloide) ? caso.horas.cristaloide : null;
    let volumen = "volumen";
    if (cri) {  // D52: inicio, velocidad y acumulado del cristaloide.
      const velocidad = pv(cri.ml_h) ? ` a ${cri.ml_h} mL/h` : "";
      volumen = `cristaloide desde las ${hm(hora(cri.inicio))}${velocidad}, ${cri.ml} mL acumulados`;
    }
    partes.push(`hemocultivos: ${reloj.hemocultivos}`, `antibiótico: ${reloj.antibiotico}`, `${volumen}: ${reloj.volumen}`);
    if (reloj.lactato_control !== "no aplica") partes.push(`control de lactato: ${reloj.lactato_control}`);
    return partes.map(sin_emojis);
  }
  function texto_ficha(caso) {
    const p = caso.paciente, h = caso.horas;
    const ident = identificacion(p);
    const r = evaluar(caso);
    const ahora = hora(h.ahora);
    const foco = p.foco ? ` · foco ${p.foco}` : "";
    const edad = !nulo(p.edad) ? `${p.edad} años` : "edad sin dato";
    const lineas = [`CÓDIGO SEPSIS · RedSalud Elqui · ${dmyhm(ahora)}`, `Paciente: ${ident} · ${edad}${foco}`];
    if (r.activa === "DATOS INVALIDOS") {
      lineas.push("No se puede evaluar: valores fuera de rango: " + r.invalidos.map(etiqueta).join(", ") + ".");
    } else {
      const news = `NEWS2 ${r.news2}${r.news2_parcial ? " parcial" : ""} (${BANDAS[r.banda]})`;
      if (r.activa === "FALTAN DATOS") lineas.push(`${news}: no cumple aún.`);
      else if (r.activa === "NO") lineas.push(`${news}: sin criterio de activación.`);
      else {
        const estado = "Código Sepsis ACTIVADO" + (r.activa === "EMERGENCIA" ? " · respuesta de EMERGENCIA" : "");
        const t0 = h.t0 ? ` T0 ${hm(hora(h.t0))}.` : "";
        lineas.push(`${news}: ${estado}.${t0}`);
        if (r.sofa === null) lineas.push("SOFA: pendiente de confirmación.");
        else {
          const veredicto = r.confirma_sepsis ? "confirma sepsis" : "no confirma (aumento menor a 2)";
          lineas.push(`SOFA ${r.sofa} (basal ${basal_sofa(p)}, aumento ${r.delta_sofa}): ${veredicto}.`);
        }
        lineas.push(`Cuadro: ${CUADROS[r.cuadro]}.`);
        if (Object.keys(r.reloj).length) lineas.push("Paquete 1ª hora: " + lineas_paquete(caso, r).join(" · ") + ".");
      }
      const textos = textos_alertas(caso, r);
      for (const a of r.alertas) lineas.push(`- ${textos[a]}`);
    }
    lineas.push(CIERRE);
    return lineas.join("\n");
  }

  // ---------- app/servidor.py (preparar, validar y guardar) ----------
  const NUMEROS = new Set(["edad", "peso_kg", "talla_cm", "sofa_basal", "fr", "spo2", "escala_spo2", "pas", "pam", "fc", "temp"]);
  const SI_NO = new Set(["sospecha_infeccion", "oxigeno"]);
  const FLOAT_PY = /^\s*[+-]?(\d+(_\d+)*\.?(\d+(_\d+)*)?|\.\d+(_\d+)*)(e[+-]?\d+(_\d+)*)?\s*$/i;
  function floatPy(texto) { // float() de Python sobre un texto
    const t = texto.trim().toLowerCase();
    if (/^[+-]?nan$/.test(t)) return NaN;
    if (/^[+-]?(inf|infinity)$/.test(t)) return t.startsWith("-") ? -Infinity : Infinity;
    if (!FLOAT_PY.test(texto)) throw new ErrorValor("no numérico");
    return Number(t.replace(/_/g, ""));
  }
  function limpiar(campo, valor) {
    if (valor === null || valor === undefined || valor === "") return null;
    if (NUMEROS.has(campo)) {
      if (typeof valor === "boolean") throw new ErrorValor(`Valor no numérico en ${campo}.`);
      let numero;
      try { numero = typeof valor === "number" ? valor : floatPy(String(valor).replace(",", ".")); }
      catch (e) { throw new ErrorValor(`Valor no numérico en ${campo}.`); }
      return numero; // En JavaScript entero y decimal son el mismo tipo de número.
    }
    if (SI_NO.has(campo)) {
      if (typeof valor !== "boolean") throw new ErrorValor(`${campo} debe ser sí o no.`);
      return valor;
    }
    if (typeof valor !== "string" || valor.length > 40) throw new ErrorValor(`Texto inválido en ${campo}.`);
    return valor.trim();
  }
  const esLetra = c => /\p{L}/u.test(c);
  function formato_iniciales(v) {
    if (typeof v !== "string" || !v || [...v].some(c => !(esLetra(c) || c === "." || c === " "))) return v;
    return [...v.toUpperCase()].filter(esLetra).map(c => `${c}.`).join("");
  }
  function formato_rut(v) {
    if (typeof v !== "string") return v;
    const may = [...v.toUpperCase()];
    const c = may.filter(x => /\p{Nd}/u.test(x) || x === "K").join("");
    const ok = [...c].length === 4 && !may.some(x => /[\p{L}\p{N}]/u.test(x) && !c.includes(x));
    return ok ? `${[...c].slice(0, 2).join("")}…${[...c].slice(2).join("")}` : v;
  }
  function armar_caso(cuerpo, t0, ahora) {
    if (!cuerpo || typeof cuerpo !== "object" || Array.isArray(cuerpo) || !esObjeto(cuerpo.paciente) || !esObjeto(cuerpo.signos))
      throw new ErrorValor("Faltan los bloques 'paciente' y 'signos'.");
    const p = cuerpo.paciente, s = cuerpo.signos, paciente = {}, signos = {};
    for (const k of ["edad", "peso_kg", "talla_cm", "sospecha_infeccion", "foco", "sofa_basal", "iniciales", "rut_parcial", "box"]) paciente[k] = limpiar(k, p[k]);
    paciente.iniciales = formato_iniciales(paciente.iniciales);
    paciente.rut_parcial = formato_rut(paciente.rut_parcial);
    for (const k of SIGNOS_REQUERIDOS) signos[k] = limpiar(k, s[k]);
    const horas = { lactato: null, lactato_control: null, hemocultivos: null, antibiotico: null, cristaloide: null, noradrenalina: null, t0, ahora: fmt(ahora) };
    return { paciente, signos, sofa_lab: null, horas };
  }
  function esObjeto(o) { return !!o && typeof o === "object" && !Array.isArray(o); }

  // Rangos de registro: [mínimo, máximo, cómo los escribe Python en el mensaje]
  const RANGOS_REGISTRO = { valor: [0, 30, "0", "30"], ml: [1, 15000, "1", "15000"], ml_h: [1, 3000, "1", "3000"], dosis_mcg_kg_min: [0.01, 5, "0.01", "5"] };
  const RANGOS_SOFA = { pao2: [20, 700, "20", "700"], fio2: [0.21, 1.0, "0.21", "1.0"], plaquetas: [0, 2000, "0", "2000"], bilirrubina: [0, 60, "0", "60"],
    creatinina: [0, 30, "0", "30"], diuresis_ml_dia: [0, 15000, "0", "15000"], glasgow: [3, 15, "3", "15"] };
  const HORA_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
  const TIPOS = ["lactato", "lactato_control", "hemocultivos", "antibiotico", "cristaloide", "noradrenalina"];

  function numero_en_rango(datos, campo, rangos, obligatorio = true) {
    let v;
    try { v = limpiar("temp", datos[campo]); } catch (e) { v = "malo"; }
    if (v === null && !obligatorio) return null;
    const [lo, hi, los, his] = rangos[campo];
    if (!esNumero(v) || !(lo <= v && v <= hi)) throw new ErrorValor(`Indicar ${campo} entre ${los} y ${his}.`.split(".").join(",").slice(0, -1) + ".");
    return v;
  }
  function hora_registro(texto, ahora) {
    const minuto = ahora - (ahora % 60000);
    if (texto === null || texto === undefined || texto === "") return minuto;
    if (typeof texto !== "string" || !HORA_RE.test(texto)) throw new ErrorValor("La hora debe ser HH:MM.");
    const d = new Date(ahora);
    let h = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), +texto.slice(0, 2), +texto.slice(3));
    if (h > ahora) h -= 86400000;
    if (ahora - h > 12 * 3600000) throw new ErrorValor("La hora no puede ser futura ni de hace más de 12 h.");
    return h;
  }
  function aplicar_registro(reg, datos, ahora) {
    const tipo = datos.tipo;
    if (!TIPOS.includes(tipo)) throw new ErrorValor("tipo de registro desconocido.");
    const h = reg.horas, texto = fmt(hora_registro(datos.hora, ahora));
    if (tipo === "lactato" || tipo === "lactato_control") {
      if (tipo === "lactato_control" && !vd(h.lactato)) throw new ErrorValor("Primero registrar el lactato inicial.");
      h[tipo] = { hora: texto, valor: numero_en_rango(datos, "valor", RANGOS_REGISTRO) };
    } else if (tipo === "hemocultivos" || tipo === "antibiotico") {
      h[tipo] = texto;
    } else if (tipo === "cristaloide") {
      // D52: el primer registro marca el inicio; se anota la velocidad (mL/h) y/o el total acumulado.
      const ml = numero_en_rango(datos, "ml", RANGOS_REGISTRO, false);
      const ml_h = numero_en_rango(datos, "ml_h", RANGOS_REGISTRO, false);
      if (ml === null && ml_h === null) throw new ErrorValor("Indicar la velocidad (mL/h) o el total acumulado (mL).");
      const previo = vd(h.cristaloide) ? h.cristaloide : { inicio: texto, ml: 0, hora_ml: texto };
      const hay = v => v !== undefined && v !== null;
      h[tipo] = { inicio: previo.inicio, ml: ml === null ? (hay(previo.ml) ? previo.ml : 0) : ml,
                  hora_ml: ml === null ? (hay(previo.hora_ml) ? previo.hora_ml : texto) : texto };
      if (ml_h !== null || hay(previo.ml_h)) h[tipo].ml_h = ml_h === null ? previo.ml_h : ml_h;
    } else {
      const aum = datos.en_aumento === undefined ? false : datos.en_aumento;
      if (typeof aum !== "boolean") throw new ErrorValor("en_aumento debe ser sí o no.");
      const previo = vd(h.noradrenalina) ? h.noradrenalina : { inicio: texto };
      h[tipo] = { inicio: previo.inicio, dosis_mcg_kg_min: numero_en_rango(datos, "dosis_mcg_kg_min", RANGOS_REGISTRO), en_aumento: aum };
    }
    return [tipo, h[tipo]];
  }
  function armar_sofa(datos) {
    const lab = esObjeto(datos) ? datos.sofa_lab : null;
    if (!esObjeto(lab)) throw new ErrorValor("Falta sofa_lab.");
    const sofa_lab = {};
    for (const c of Object.keys(RANGOS_SOFA)) sofa_lab[c] = numero_en_rango(lab, c, RANGOS_SOFA, c !== "diuresis_ml_dia");
    if (typeof lab.soporte_respiratorio !== "boolean") throw new ErrorValor("soporte_respiratorio debe ser sí o no.");
    sofa_lab.soporte_respiratorio = lab.soporte_respiratorio;
    const basal = numero_en_rango(datos, "sofa_basal", { sofa_basal: [0, 24, "0", "24"] }, false);
    return [sofa_lab, basal];
  }
  function completar_signos(reg, datos) {
    if (!esObjeto(datos)) throw new ErrorValor("Indicar al menos un signo.");
    const faltan = SIGNOS_REQUERIDOS.filter(k => nulo(reg.signos[k]));
    if (Object.keys(datos).some(k => !faltan.includes(k)))
      throw new ErrorValor("Solo se completan los signos que faltan: " + faltan.map(etiqueta).join(", ") + ".");
    const nuevos = {};
    for (const [k, v] of Object.entries(datos)) { const x = limpiar(k, v); if (x !== null) nuevos[k] = x; }
    if (!Object.keys(nuevos).length) throw new ErrorValor("Indicar al menos un signo.");
    const signos = Object.assign({}, reg.signos, nuevos);
    const [, invalidos] = validar(Object.assign({}, reg, { signos }));
    const malos = invalidos.filter(k => k in nuevos);
    if (malos.length) throw new ErrorValor("Fuera de rango: " + malos.map(etiqueta).join(", ") + ".");
    reg.signos = signos;
    return nuevos;
  }
  const GRAVEDAD = [["⛔", 4], ["🔴", 3], ["🟡", 2], ["🟢", 1]];
  const DESTINOS = ["Hospitalización", "UPC", "Pabellón (control de foco)", "Traslado", "Alta", "Sepsis descartada", "Fallecido"];
  function abierto(reg) { if (reg.estado === "cerrado") throw new ErrorCerrado(); }
  function caso_a_la_hora(reg, ahora) {
    const h = vd(reg.cierre) ? reg.cierre.hora : fmt(ahora);
    return Object.assign({}, reg, { horas: Object.assign({}, reg.horas, { ahora: h }) });
  }
  function texto_cierre(reg, ahora) {
    const lineas = texto_ficha(caso_a_la_hora(reg, ahora)).split("\n");
    if (vd(reg.cierre)) lineas.splice(lineas.length - 1, 0, `Cierre del código: ${reg.cierre.hora.slice(11)} · ${reg.cierre.destino}.`);
    return lineas.join("\n");
  }
  function para_tablero(reg, ahora) {
    const caso = caso_a_la_hora(reg, ahora);
    const ah = hora(caso.horas.ahora);
    const r = evaluar(caso), textos = textos_alertas(caso, r);
    const vals = Object.values(r.reloj);
    const gs = []; for (const [e, gr] of GRAVEDAD) for (const v of vals) if (v.includes(e)) gs.push(gr);
    return Object.assign({}, reg, { resultado: r, alertas_texto: r.alertas.filter(a => a in textos).map(a => textos[a]),
      gravedad: gs.length ? Math.max(...gs) : 0, min_desde_t0: minutos(hora(reg.horas.t0), ah) });
  }
  function validar_box(box) {
    if (typeof box !== "string" || !(1 <= box.trim().length && box.trim().length <= 10)) throw new ErrorValor("Indicar el box (1 a 10 caracteres).");
  }

  global.Sepsis = { ErrorValor, ErrorCerrado, hora, fmt, ahoraPared, num, g, redondear,
    news2_detalle, news2, evaluar, validar, sofa_detalle, textos_alertas, texto_ficha, identificacion, ETIQUETAS, etiqueta,
    limpiar, formato_iniciales, formato_rut, armar_caso, aplicar_registro, armar_sofa, completar_signos,
    abierto, caso_a_la_hora, texto_cierre, para_tablero, validar_box, DESTINOS, FORMATO_HORA };
})(typeof window !== "undefined" ? window : globalThis);
