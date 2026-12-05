# Guía del Panel de Administración — SlotBrain

> Manual práctico para el dueño / administrador: qué ofrece cada sección del panel y cómo configurarla paso a paso.
>
> Las capturas corresponden a la versión actual del panel (con calendario de citas, selectores modernos y modo claro/oscuro).

---

## 1. Entrar al panel

1. Abre la dirección del panel (`/admin.html` junto a la URL del servidor).
2. Escribe tu **correo** y **contraseña**.
3. Pulsa **Iniciar sesión**.

Si es tu primer ingreso con una clave temporal, el panel te avisará que debes cambiarla.

![Pantalla de login](guia-panel/01-login.png)

> 💡 El botón de sol/luna (arriba a la derecha en el login, y junto a tu usuario dentro del panel) cambia entre **modo oscuro y claro**. La preferencia queda guardada en tu navegador.

---

## 2. Empresas

Cada negocio que usa el agente es una **empresa**. Como superadmin ves la lista completa; si entras como dueño/staff, verás solo *Tu Empresa*.

![Lista de empresas](guia-panel/02-empresas-lista.png)

### Crear una empresa

1. Pulsa **Crear primera empresa** (o **Nueva empresa** en la cabecera).
2. Completa los **datos básicos**:
   - **Nombre** (obligatorio) — cómo se llamará el negocio en todo el sistema.
   - **Descripción**, **teléfono de contacto** y **dirección** (opcionales, se usan para el contexto del agente).
   - **Zona horaria** — la agenda del negocio trabaja en hora local de esta zona.
   - **Mensaje de bienvenida** y **mensaje de confirmación de cita** — los envía el agente por WhatsApp. Usa las variables `{nombre}`, `{servicio}`, `{fecha}`, `{hora}`, `{nombre_negocio}` entre llaves; el agente las reemplaza automáticamente.

![Modal nueva empresa — datos](guia-panel/03-modal-empresa-datos.png)

3. En la sección **Marca y nicho** puedes personalizar la identidad:
   - **Logo** y **color de la marca** — pintan el panel y la landing con los colores del negocio (el panel cambia al color definido al entrar).
   - **Moneda** y **recordatorios** (cuántas horas antes se avisa al profesional y al cliente).
   - **Código de país** — prefijo que se asume para los teléfonos digitados en el panel (ej. `57` para Colombia).
   - **Cómo llamo a lo que vendes / al profesional** — el agente usará esas palabras ("servicio", "barbero", "consulta", etc.) para sonar natural en cada nicho.
   - **Indicaciones del agente** — reglas propias del negocio que el agente incluye en su prompt sin poder sobrepasar las reglas de seguridad.

![Modal nueva empresa — marca y nicho](guia-panel/04-modal-empresa-marca.png)

4. Pulsa **Guardar empresa**.

> 👤 Si estás creando la empresa para un cliente, usa el bloque **"Entregar acceso al propietario"** (correo del dueño): al guardar se crea su usuario con una clave temporal que se muestra **una sola vez**.

---

## 3. Números de WhatsApp

Cada número de WhatsApp conectado pertenece a **una empresa**; es lo que hace que el bot "sea" ese negocio.

![Sección números](guia-panel/05-numeros-lista.png)

### Conectar un número (paso a paso)

1. Selecciona la empresa en el selector superior.
2. Pulsa **Conectar mi número con Meta (paso a paso)**.
3. Completa el formulario:

![Modal conectar número](guia-panel/06-modal-numero.png)

   - **Teléfono** en formato internacional, con código de país y **sin `+`** (ej. `573001234567`).
   - **Phone Number ID** — lo obtienes en *Meta for Developers → WhatsApp → API Setup*.
   - **Token permanente de Meta** — se guarda **cifrado** en la base y nunca vuelve a mostrarse.
   - **Modo**: *Prueba* o *Producción*.

> ⚠️ **Modo PRUEBA (piloto):** el número de prueba de Meta es **uno por aplicación** y solo acepta escribir a **máximo 5 destinatarios verificados** (los que registres en *Meta for Developers → API Setup → "To"*). Cuando el número aparezca en ese modo, el panel muestra un aviso ámbar explicándolo. Para atender clientes reales, migra el número a **modo producción** conectando la línea real del negocio.

---

## 4. Plantillas de WhatsApp

Las plantillas son mensajes **aprobados por Meta** que permiten escribir al cliente **fuera de la ventana de 24 horas** (recordatorios, confirmaciones, avisos).

![Lista de plantillas](guia-panel/07-plantillas-lista.png)

- Selecciona la empresa, pulsa **Nueva plantilla** y elige la **categoría** (UTILITY para avisos de servicio) y el **estado** (borrador o enviada a revisión).

![Modal de plantilla](guia-panel/08-modal-plantilla.png)

- El editor muestra la **vista previa** con los placeholders (`{{1}}`, `{{2}}`…) y el cuerpo del mensaje.
- Las plantillas deben aprobarse en Meta antes de usarse en el envío automático.

---

## 5. Profesionales

Cada profesional (barbero, médico, consultor…) tiene su agenda y sus servicios dentro de la empresa.

![Lista de profesionales](guia-panel/09-profesionales-lista.png)

### Crear un profesional

1. Pulsa **Agregar profesional**:

![Modal profesional](guia-panel/10-modal-profesional.png)

   - **Nombre** (obligatorio) y **teléfono** de contacto (solo para identificarlo en el panel).
   - **Horario propio** (opcional, en JSON): si lo dejas vacío usa el horario de la empresa. Ejemplo para un profesional que atiende lunes en la mañana y martes en la tarde:

     ```json
     {"lun":[["09:00","13:00"]],"mar":[["14:00","19:00"]]}
     ```
   - **Duración de cada turno (min)**: el "grano" de la agenda (ej. cada 30 minutos).
   - **Orden de preferencia**: cuando un cliente pide "el que antes pueda", se prefieren los números más bajos.

### Servicios que ofrece cada profesional

2. En la tarjeta del profesional, abre **Servicios**:

![Modal servicios del profesional](guia-panel/11-modal-servicios-profesional.png)

   - Marca los servicios que ofrece ese profesional.
   - **Si no marcas ninguno, el profesional ofrece todos los servicios de la empresa** (regla por profesional, no global).

---

## 6. Servicios

El catálogo de lo que vende el negocio, con su precio y duración (los precios se muestran en la moneda de la empresa).

![Lista de servicios](guia-panel/12-servicios-lista.png)

1. Pulsa **Nuevo servicio** y completa:

![Modal servicio](guia-panel/13-modal-servicio.png)

   - **Nombre** y **precio** (obligatorios).
   - **Duración en minutos**: define cuánto bloquea la cita en la agenda.
2. Guarda. El agente puede cotizar y agendar este servicio de inmediato.

---

## 7. Citas

Aquí ves todo lo que el agente (WhatsApp) y el panel han agendado, en **dos vistas**: calendario y lista.

![Calendario de citas](guia-panel/14-citas-calendario.png)

- **Calendario (vista por defecto):** cada día muestra hasta 3 citas con su hora y cliente, **coloreadas por estado**:
  - 🟡 ámbar = *agendada* · 🟢 verde = *confirmada* · 🔵 azul = *completada* · 🔴 rojo = *cancelada* · ⚪ gris = *no asistió*.
- **Navega** con las flechas ‹ › o el botón **Hoy**. El encabezado muestra cuántas citas hay en el mes.
- **Toca un día** para ver el detalle:

![Modal detalle del día](guia-panel/15-citas-detalle-dia.png)

  - Dentro del modal puedes **cambiar el estado** de una cita con el selector (agendada → confirmada → completada / cancelada / no asistió) y se actualiza al instante.
- **Vista lista** (icono de la esquina): todas las citas con filtros **DESDE / HASTA**, útil para buscar un rango específico.

![Lista de citas](guia-panel/16-citas-lista.png)

> 💡 Si una cita muestra el badge rojo *"recordatorio fallido"*, pasa el mouse/toca para ver el motivo (normalmente falta de token del número o destinatario no verificado en modo prueba).

---

## 8. Modo claro

Todo el panel también funciona en claro, conservando el color de marca de la empresa:

![Panel en modo claro](guia-panel/17-panel-modo-claro.png)

---

## 9. En el celular

El panel es responsive: en móvil hay una **barra superior** con el botón de menú, el calendario se compacta (puntos de color por estado) y los formularios/modales se adaptan a la pantalla.

![Calendario móvil](guia-panel/18-movil-calendario.png)

![Menú en móvil](guia-panel/19-movil-menu.png)

![Detalle del día en móvil](guia-panel/20-movil-detalle-dia.png)

![Modal de empresa en móvil](guia-panel/21-movil-modal-empresa.png)

---

## 10. Orden recomendado de configuración (primera vez)

1. **Empresa** (sección 2) — datos, zona horaria, mensajes del agente.
2. **Número de WhatsApp** (sección 3) — conectar el número en modo prueba y verificar destinatarios en Meta.
3. **Servicios** (sección 6) — catálogo con precios y duraciones.
4. **Profesionales** (sección 5) — horarios y qué servicios ofrece cada uno.
5. **Probar el bot** — escribe al número desde WhatsApp con un teléfono verificado y agenda una cita de prueba.
6. **Plantillas** (sección 4) — para recordatorios/avisos fuera de la ventana de 24 h (opcional al inicio).

## 11. Preguntas rápidas

- **¿El cliente puede reprogramar?** Sí, escribe al número y el agente lo hace ("mueve mi cita…"); también puedes cancelar desde Citas.
- **¿Varios negocios en un mismo panel?** Sí, cada empresa tiene su número, servicios, profesionales y agenda.
- **¿El token de Meta es seguro?** Se guarda cifrado y nunca vuelve a mostrarse; para rotarlo, edita el número y guarda uno nuevo.
- **¿La agenda respeta la zona horaria?** Sí: la agenda trabaja en la zona horaria de la empresa y los recordatorios salen en la hora local del negocio.
