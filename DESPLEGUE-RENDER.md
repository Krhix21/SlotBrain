# Despliegue en Render

SlotBrain es un servicio Node sin paso de build: no hay navegador, ni
compilación, ni disco que montar. Todo el estado vive en Supabase.

## Requisitos

- Cuenta en Render y el repositorio en GitHub
- Proyecto de Supabase con la base migrada
- Clave de Claude (`ANTHROPIC_API_KEY`) y de Groq (`GROQ_API_KEY`, solo para transcribir notas de voz)
- App de Meta con WhatsApp Cloud API
- *(Opcional)* Endpoint de voz en Modal, si quieres responder notas de voz con voz clonada

## 1. Base de datos

En el SQL Editor de Supabase ejecuta `supabase-schema.sql` y después los archivos `supabase-migracion-*.sql`
en orden numérico. Se pueden volver a ejecutar sin romper nada.

## 2. Antes de desplegar

```bash
npm test     # reglas del código, sin red: debe pasar todo
```

Si cambiaste prompts o tools, corre también los evals (ver `evals/README.md`).

El `.gitignore` ya excluye `node_modules`, `.env` y los resultados de evals.

## 3. Web Service en Render

| Campo | Valor |
|---|---|
| Runtime | Node |
| Build command | `npm ci --omit=dev` |
| Start command | `npm start` |
| Health check path | `/health` |

También hay un `Dockerfile` (Node 22 slim) si prefieres desplegar como
contenedor; para este proyecto el servicio Node nativo de Render es más simple.

## 4. Variables de entorno

```
# Modelo de lenguaje (LLM)
LLM_PROVEEDOR=claude
ANTHROPIC_API_KEY=
LLM_MODELO=claude-haiku-5-5
GROQ_API_KEY=            # transcripción de notas de voz

# Base de datos
SUPABASE_URL=
SUPABASE_KEY=

# WhatsApp (Meta)
META_VERIFY_TOKEN=
META_APP_SECRET=
META_PHONE_NUMBER_ID=
META_WHATSAPP_TOKEN=
APP_ENCRYPTION_KEY=

# Voz clonada (opcional)
MODAL_VOICE_URL=

# Servidor y panel
ADMIN_USER=
ADMIN_PASSWORD=
```

Notas:

- **`PORT`:** no lo pongas. Render asigna el puerto y la app lo lee solo.
- **Varios números de WhatsApp:** usa `META_TOKENS_JSON` en **una sola
  línea**: `{"111111111111111":"token-a","222222222222222":"token-b"}`.
  Los tokens que se conectan desde el panel se guardan cifrados con
  `APP_ENCRYPTION_KEY`. **No pierdas esa clave:** sin ella hay que volver a
  conectar los números.
- **`ADMIN_USER` / `ADMIN_PASSWORD`:** solo crean el superadmin la primera vez,
  cuando la tabla `usuarios_admin` está vacía. Después los usuarios se manejan
  desde el panel o con `npm run crear-usuario`.
- **`MODAL_VOICE_URL` vacío:** las notas de voz se entienden igual, pero se
  responden por texto.

Genera `APP_ENCRYPTION_KEY` con:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

## 5. Meta: conectar el webhook

Con el servicio ya desplegado, en la app de Meta → WhatsApp → Webhooks:

- **Callback URL:** `https://tu-servicio.onrender.com/webhook/whatsapp`
- **Verify token:** el mismo de `META_VERIFY_TOKEN`
- Suscríbete al campo **messages**

Meta hace un GET para verificar y luego un POST por cada mensaje. El servidor
responde 200 de inmediato, procesa en segundo plano y verifica la firma con
`META_APP_SECRET`.

## 6. Primer arranque

El log debe mostrar algo así:

```
🚀 Servidor escuchando en el puerto 10000
📱 SlotBrain (agente de citas por WhatsApp, Meta Cloud API) iniciado.
🕘 Scheduler de notificaciones activo (cada minuto, con digest).
✅ 1 número(s) de respuesta activo(s):
   • 573001234567 → 123456789012345
```

Luego entra a `https://tu-servicio.onrender.com/admin.html` y configura
empresa, número, profesionales y servicios (pasos en el README).

Si sale `No hay ningún número activo en numeros_bot`, el servidor está vivo
pero ignorará los mensajes hasta que registres el número en el panel.

## Plan de Render

El plan gratuito duerme la instancia tras 15 minutos sin tráfico y tarda unos
segundos en despertar. Para un agente de citas eso pesa:

- el primer mensaje tras un rato sin uso puede tardar o llegar a Meta como
  error (Meta lo reintenta más tarde),
- el **scheduler** (recordatorios, resumen matutino, ofertas de lista de
  espera) no corre mientras la instancia duerme.

Para un negocio real usa el plan **Starter** o superior. El gratuito sirve para
pruebas.

## Health check

`GET /health` consulta Supabase y responde `{"ok":true,"supabase":true}`.
Si Supabase no responde devuelve 503, y Render reinicia el servicio.

## Problemas frecuentes

**"El número X no está registrado en numeros_bot"**
El número se guardó con otro formato. La tabla guarda solo dígitos, con código
de país y sin `+`. Ej.: `573001234567`.

**El agente responde pero no ofrece horas**
Revisa el horario de la empresa o del profesional, que el profesional esté
activo y que el servicio tenga duración. Si el log dice `No pude leer la
agenda`, es un error al consultar Supabase.

**El dueño escribe y el agente lo trata como cliente**
Registra su teléfono en el panel (usuario propietario/staff o ficha del
profesional), con código de país.

**Errores de Meta al enviar.** El log los explica en lenguaje claro
(`erroresMeta.js`). Los más comunes:

| Código | Qué significa |
|---|---|
| 131047 | Pasaron más de 24 h desde el último mensaje del cliente: solo se puede escribir con una plantilla aprobada |
| 131049 | Meta frenó el mensaje para proteger al usuario de exceso de mensajes |
| 131030 | Número de prueba: el destinatario no está en la lista permitida |
| 190 | Token de Meta inválido o vencido: genera uno nuevo |

