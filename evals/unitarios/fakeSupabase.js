// ============================================================
// Supabase falso, en memoria, para los tests.
//
// Implementa solo la parte del query builder que usa el código
// (select/eq/in/gte/lt/ilike/order/limit/insert/update/maybeSingle).
// Se instala en require.cache ANTES de cargar los módulos de la app, así
// `createClient()` devuelve este objeto y ningún test toca la base real.
// ============================================================

const Module = require('module');

function crearDb(inicial = {}) {
    const tablas = {};
    for (const [nombre, filas] of Object.entries(inicial)) {
        tablas[nombre] = filas.map(f => ({ ...f }));
    }
    return tablas;
}

class Consulta {
    constructor(db, tabla) {
        this.db = db;
        this.tabla = tabla;
        this.filtros = [];
        this.op = 'select';
        this.datos = null;
        this.orden = null;
        this.limite = null;
        this.uno = false;
    }

    filas() {
        if (!this.db[this.tabla]) this.db[this.tabla] = [];
        return this.db[this.tabla];
    }

    select() { return this; }
    eq(col, val) { this.filtros.push(f => f[col] === val); return this; }
    in(col, vals) { this.filtros.push(f => vals.includes(f[col])); return this; }
    gte(col, val) { this.filtros.push(f => f[col] >= val); return this; }
    lt(col, val) { this.filtros.push(f => f[col] < val); return this; }
    ilike(col, patron) {
        const re = new RegExp('^' + patron.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/%/g, '.*') + '$', 'i');
        this.filtros.push(f => re.test(String(f[col] ?? '')));
        return this;
    }
    order(col) { this.orden = col; return this; }
    limit(n) { this.limite = n; return this; }
    maybeSingle() { this.uno = true; return this; }
    single() { this.uno = true; return this; }
    insert(datos) { this.op = 'insert'; this.datos = datos; return this; }
    update(datos) { this.op = 'update'; this.datos = datos; return this; }

    coinciden() {
        return this.filas().filter(f => this.filtros.every(fn => fn(f)));
    }

    ejecutar() {
        if (this.op === 'insert') {
            const nuevas = (Array.isArray(this.datos) ? this.datos : [this.datos])
                .map((f, i) => ({ id: `${this.tabla}-${this.filas().length + i + 1}`, ...f }));
            this.filas().push(...nuevas);
            return { data: nuevas, error: null };
        }

        if (this.op === 'update') {
            const afectadas = this.coinciden();
            afectadas.forEach(f => Object.assign(f, this.datos));
            return { data: afectadas, error: null };
        }

        let filas = this.coinciden().map(f => ({ ...f }));

        // Imita el join `trabajadores(nombre)` que hace PostgREST en citas.
        if (this.tabla === 'citas') {
            const trabajadores = this.db.trabajadores || [];
            filas = filas.map(f => ({
                ...f,
                trabajadores: trabajadores.find(t => t.id === f.trabajador_id) || null
            }));
        }

        if (this.orden) {
            const col = this.orden;
            filas.sort((a, b) => String(a[col] ?? '').localeCompare(String(b[col] ?? '')));
        }
        if (this.limite != null) filas = filas.slice(0, this.limite);
        if (this.uno) return { data: filas[0] || null, error: null };
        return { data: filas, error: null };
    }

    then(resolver, rechazar) {
        return Promise.resolve().then(() => this.ejecutar()).then(resolver, rechazar);
    }
}

/**
 * Instala el falso. Devuelve `db`: los tests lo llenan antes de cada caso
 * y lo leen después para comprobar qué se escribió.
 */
function instalarSupabaseFalso() {
    const db = {};
    const cliente = { from: tabla => new Consulta(db, tabla) };

    const id = require.resolve('@supabase/supabase-js');
    const modulo = new Module(id);
    modulo.exports = { createClient: () => cliente };
    modulo.loaded = true;
    require.cache[id] = modulo;

    return {
        db,
        reiniciar(inicial) {
            for (const k of Object.keys(db)) delete db[k];
            Object.assign(db, crearDb(inicial));
        }
    };
}

module.exports = { instalarSupabaseFalso };
