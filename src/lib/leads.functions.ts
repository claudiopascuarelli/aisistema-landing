import { createServerFn } from "@tanstack/react-start";
import Anthropic from "@anthropic-ai/sdk";
import nodemailer from "nodemailer";
import { z } from "zod";
import { supabaseAdmin } from "@/integrations/supabase/client.server";

const Q_OPTIONS = {
  empleados: ["1-5", "6-20", "21-50", "50+"],
  sistema_actual: ["excel", "enlatado", "a-medida", "nada"],
  urgencia: ["ya", "1-3m", "3-6m", "investigando"],
  presupuesto: ["definido", "estimado", "sin-definir", "no-se"],
  decisor: ["si", "co-decisor", "influyo", "no"],
} as const;

const LeadSchema = z.object({
  nombre: z.string().min(1).max(120),
  empresa: z.string().min(1).max(120),
  rubro: z.string().max(120).optional().default(""),
  email: z.string().email().max(200),
  telefono: z.string().max(40).optional().default(""),
  mensaje: z.string().max(2000).optional().default(""),
  q_empleados: z.enum(Q_OPTIONS.empleados),
  q_sistema_actual: z.enum(Q_OPTIONS.sistema_actual),
  q_urgencia: z.enum(Q_OPTIONS.urgencia),
  q_presupuesto: z.enum(Q_OPTIONS.presupuesto),
  q_decisor: z.enum(Q_OPTIONS.decisor),
  // Página por la que llegó (?origen= en el link). Sin origen = portada o directo.
  origen: z.string().max(60).optional().default(""),
  // Campo trampa, invisible en el formulario: si viene con algo, lo completó un bot.
  sitio_web: z.string().max(200).optional().default(""),
});

type LeadInput = z.infer<typeof LeadSchema>;

// Scoring 0-100
function scoreLead(d: LeadInput): { score: number; semaforo: "verde" | "amarillo" | "rojo" } {
  let s = 0;

  // Tamaño (PyME real)
  s += { "1-5": 10, "6-20": 25, "21-50": 25, "50+": 15 }[d.q_empleados];

  // Sistema actual (más dolor = más fit)
  s += { excel: 25, enlatado: 18, "a-medida": 10, nada: 22 }[d.q_sistema_actual];

  // Urgencia
  s += { ya: 25, "1-3m": 20, "3-6m": 10, investigando: 3 }[d.q_urgencia];

  // Presupuesto
  s += { definido: 15, estimado: 12, "sin-definir": 5, "no-se": 2 }[d.q_presupuesto];

  // Decisor
  s += { si: 10, "co-decisor": 8, influyo: 5, no: 1 }[d.q_decisor];

  const score = Math.min(100, Math.max(0, s));
  const semaforo = score >= 70 ? "verde" : score >= 45 ? "amarillo" : "rojo";
  return { score, semaforo };
}

async function draftEmailWithAI(d: LeadInput, score: number, semaforo: string): Promise<string> {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) return fallbackEmail(d, semaforo);

  const sistema = `Sos un asistente comercial de Aisistema, la empresa de Claudio Pascuarelli. El producto es AIGestión, un sistema de gestión para PyMEs argentinas.
Nombres: cuando hables del sistema decí siempre "AIGestión" (nunca "Aisistema"); "Aisistema" va solo en la firma.
Tu tarea: redactar un mail breve, cálido y profesional en español rioplatense (vos/tenés) respondiendo a un lead que pidió una demo.
Adaptá el tono y next-step al semáforo de calificación:
- verde: alta prioridad, proponer una demo de 30 minutos y pedirle qué días y franja (mañana/tarde) le quedan cómodos, o que deje un teléfono para llamarlo. Mostrar entusiasmo.
- amarillo: interés genuino, pedir 2-3 datos extra (rubro detallado, prioridades, plazo) antes de la demo.
- rojo: agradecer, ofrecer responder por mail cualquier duda y dejar puerta abierta sin presionar.

REGLA ABSOLUTA — no inventes nada que no esté en los datos del lead:
- No menciones clientes, casos de éxito, cantidad de usuarios, años de operación ni resultados de terceros.
- Nunca escribas frases del tipo "ya trabajamos con", "varios clientes del rubro", "empresas como la tuya confían en nosotros" ni equivalentes.
- Hablá de lo que el sistema hace y de cómo resuelve lo que el lead contó. No de quién lo usa.
- Si no tenés un dato concreto para respaldar una afirmación, no la hagas.
- No propongas días ni horarios concretos: no conocés la agenda. No prometas plazos ni envío de material.
- No menciones el piloto, precios ni condiciones comerciales: eso se presenta en la entrevista.

Reglas: máximo 140 palabras, asunto + cuerpo + firma "Claudio Pascuarelli — Aisistema". Escribí en primera persona del singular (yo), nunca "nosotros" ni "el equipo". No menciones el score ni el semáforo internamente.
Devolvé SOLO el mail en texto plano, empezando con "Asunto:".`;

  const usuario = `Lead:
- Nombre: ${d.nombre}
- Empresa: ${d.empresa}
- Rubro: ${d.rubro || "no indicado"}
- Empleados: ${d.q_empleados}
- Sistema actual: ${d.q_sistema_actual}
- Urgencia: ${d.q_urgencia}
- Presupuesto: ${d.q_presupuesto}
- Decisor: ${d.q_decisor}
- Mensaje: ${d.mensaje || "(no dejó mensaje)"}

Calificación interna: score=${score}, semáforo=${semaforo}.`;

  try {
    const res = await new Anthropic({ apiKey }).messages.create({
      model: "claude-opus-4-8",
      max_tokens: 1024, // el mail son máximo 140 palabras
      system: sistema,
      messages: [{ role: "user", content: usuario }],
    });
    const text = res.content.find(b => b.type === "text")?.text.trim();
    return text || fallbackEmail(d, semaforo);
  } catch {
    return fallbackEmail(d, semaforo);
  }
}

function fallbackEmail(d: LeadInput, semaforo: string): string {
  const next =
    semaforo === "verde"
      ? "Te propongo una llamada de 30 minutos para mostrarte el sistema funcionando. Contame qué días y franja (mañana/tarde) te quedan cómodos, o pasame un teléfono y te llamo."
      : semaforo === "amarillo"
      ? "Antes de coordinar la demo me gustaría conocer un poco más tu operación. ¿Te paso 3 preguntas por mail?"
      : "Si te surge cualquier duda, respondé este mail. Cuando quieras avanzar, estoy a un mensaje.";
  return `Asunto: ${d.nombre}, gracias por tu consulta\n\nHola ${d.nombre},\n\nRecibí tu consulta sobre ${d.empresa}. ${next}\n\nQuedo atento.\n\nClaudio Pascuarelli — Aisistema`;
}

export const submitLead = createServerFn({ method: "POST" })
  .inputValidator((data: unknown) => LeadSchema.parse(data))
  .handler(async ({ data }) => {
    // Al bot se le responde igual que a una persona, para que no aprenda a esquivarlo.
    // ponytail: solo frena bots que llenan el formulario; quien llame directo al servidor
    // no lo manda. Si aparece spam así, agregar límite por IP en el firewall de Vercel.
    if (data.sitio_web) return { ok: true as const };

    const { score, semaforo } = scoreLead(data);
    const aiEmail = await draftEmailWithAI(data, score, semaforo);

    const { error } = await supabaseAdmin.from("leads").insert({
      nombre: data.nombre,
      empresa: data.empresa,
      rubro: data.rubro || null,
      email: data.email,
      telefono: data.telefono || null,
      mensaje: data.mensaje || null,
      empleados: data.q_empleados,
      q_sistema_actual: data.q_sistema_actual,
      q_urgencia: data.q_urgencia,
      q_presupuesto: data.q_presupuesto,
      q_decisor: data.q_decisor,
      score,
      semaforo,
      ai_email: aiEmail,
      origen: data.origen || null,
    });

    // Si la base falla (por ejemplo, Supabase pausó el proyecto) el lead igual le llega
    // a Claudio por mail. Solo se muestra error si no quedó en ningún lado.
    if (error) console.error("submitLead insert error", error);
    const avisado = await notifyClaudio(data, score, semaforo, aiEmail, !error);
    if (error && !avisado) {
      throw new Error("No pudimos registrar tu consulta. Probá de nuevo o escribinos a claudio@aisistema.net.");
    }

    // Al prospecto no le vuelve nada de la calificación: el puntaje, el semáforo y el
    // borrador de respuesta son internos y van por mail a Claudio.
    return { ok: true as const };
  });

// Aviso interno por SMTP de Hostinger. Devuelve si el mail salió.
async function notifyClaudio(
  d: LeadInput,
  score: number,
  semaforo: string,
  aiEmail: string,
  guardado: boolean,
): Promise<boolean> {
  const user = process.env.SMTP_USER;
  const pass = process.env.SMTP_PASS;
  if (!user || !pass) {
    console.error("notifyClaudio: faltan SMTP_USER / SMTP_PASS");
    return false;
  }
  const icono = { verde: "🟢", amarillo: "🟡", rojo: "🔴" }[semaforo] ?? "";
  const cuerpo = `${guardado ? "" : "⚠️ NO QUEDÓ GUARDADO EN LA BASE (¿Supabase pausado?). Este mail es el único registro.\n\n"}${icono} ${semaforo.toUpperCase()} — ${score}/100

Nombre: ${d.nombre}
Empresa: ${d.empresa}
Rubro: ${d.rubro || "-"}
Email: ${d.email}
Teléfono: ${d.telefono || "-"}

Empleados: ${d.q_empleados}
Sistema actual: ${d.q_sistema_actual}
Urgencia: ${d.q_urgencia}
Presupuesto: ${d.q_presupuesto}
Decisor: ${d.q_decisor}

Mensaje:
${d.mensaje || "-"}

Llegó desde: ${d.origen || "portada / directo"}

──────── Respuesta sugerida (revisala antes de mandarla) ────────

${aiEmail}`;
  try {
    await nodemailer
      .createTransport({ host: "smtp.hostinger.com", port: 465, secure: true, auth: { user, pass } })
      .sendMail({
        from: `Formulario aisistema.net <${user}>`,
        to: process.env.LEADS_NOTIFY_TO || user,
        replyTo: d.email,
        subject: `${guardado ? "" : "⚠️ SIN GUARDAR · "}${icono} Nuevo lead: ${d.nombre} — ${d.empresa} (${score}/100)`,
        text: cuerpo,
      });
    return true;
  } catch (e) {
    console.error("notifyClaudio: no se pudo enviar", e);
    return false;
  }
}
